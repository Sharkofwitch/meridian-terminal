import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager, suppress
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path

from pydantic import AwareDatetime, BaseModel, Field, ValidationError

from .models import (
    AlertEvent,
    AlertReading,
    AlertRow,
    AlertRule,
    AlertSnapshot,
    AlertStatus,
    CreateAlert,
    FilingRule,
    ManageAlert,
)
from .providers import SourceError

SOURCE = "Local alerts"
LIMIT = 10
HISTORY = 50
MINUTES = 5
INTERVAL = timedelta(minutes=MINUTES)


class RuleState(BaseModel):
    rule: AlertRule
    activeSince: AwareDatetime
    paused: bool = False
    checkedAt: AwareDatetime | None = None
    reading: AlertReading | None = None
    issue: str | None = None
    # Event identity survives failures, history rotation and API restarts.
    matched: bool = False
    latestDay: date | None = None
    seen: set[str] = Field(default_factory=set)
    hasFilingBaseline: bool = False

    def row(self, key: int, now: datetime) -> AlertRow:
        status: AlertStatus
        issue = self.issue
        if self.paused:
            status = "paused"
        elif not self.checkedAt:
            if now - self.activeSince > timedelta(seconds=30):
                status, issue = "unavailable", "The first check is overdue."
            else:
                status = "pending"
        elif now - self.checkedAt > INTERVAL + timedelta(seconds=30):
            status, issue = "unavailable", "The next check is overdue."
        elif issue:
            status = "unavailable"
        else:
            status = "met" if self.matched else "watching"
        return AlertRow(
            id=key,
            rule=self.rule,
            state=status,
            checkedAt=self.checkedAt,
            reading=self.reading,
            issue=issue,
        )


@dataclass
class Check:
    key: int
    revision: int
    state: RuleState

    def save(self, db: sqlite3.Connection) -> bool:
        # A pause, resume or deletion during a network read invalidates that read.
        return (
            db.execute(
                "UPDATE rules SET body=?, revision=revision+1 WHERE id=? AND revision=?",
                (self.state.model_dump_json(), self.key, self.revision),
            ).rowcount
            == 1
        )


class AlertStore:
    def __init__(self, path: Path) -> None:
        self.path = path

    @contextmanager
    def _open(self, *, write: bool) -> Iterator[sqlite3.Connection]:
        try:
            with suppress(FileExistsError):
                self.path.touch(mode=0o600, exist_ok=False)
            with closing(sqlite3.connect(self.path, timeout=1)) as db, db:
                db.execute(
                    """CREATE TABLE IF NOT EXISTS rules (
                        id INTEGER PRIMARY KEY AUTOINCREMENT, revision INTEGER, body TEXT)"""
                )
                db.execute(
                    """CREATE TABLE IF NOT EXISTS events (
                        id INTEGER PRIMARY KEY AUTOINCREMENT, rule INTEGER, at TEXT, reading TEXT)"""
                )
                db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                yield db
        except (OSError, sqlite3.Error, ValidationError, ValueError, KeyError) as exc:
            raise SourceError(SOURCE, "Local alert storage is unavailable.") from exc

    @staticmethod
    def _rules(db: sqlite3.Connection) -> dict[int, Check]:
        return {
            key: Check(key, revision, RuleState.model_validate_json(body))
            for key, revision, body in db.execute(
                "SELECT id, revision, body FROM rules ORDER BY id"
            )
        }

    def active(self) -> list[Check]:
        with self._open(write=False) as db:
            return [c for c in self._rules(db).values() if not c.state.paused]

    def record(self, check: Check, events: list[AlertReading]) -> None:
        at = check.state.checkedAt
        assert at is not None
        with self._open(write=True) as db:
            if not check.save(db) or not events:
                return
            db.executemany(
                "INSERT INTO events(rule, at, reading) VALUES (?, ?, ?)",
                [
                    (check.key, at.isoformat(), event.model_dump_json())
                    for event in events
                ],
            )
            db.execute(
                "DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT ?)",
                (HISTORY,),
            )

    def _change(
        self, db: sqlite3.Connection, edit: CreateAlert | ManageAlert, now: datetime
    ) -> None:
        rules = self._rules(db)
        if isinstance(edit, CreateAlert):
            if len(rules) >= LIMIT:
                raise SourceError(SOURCE, f"Keep at most {LIMIT} rules.", 409)
            if any(c.state.rule == edit.rule for c in rules.values()):
                raise SourceError(SOURCE, "This rule already exists.", 409)
            db.execute(
                "INSERT INTO rules(revision, body) VALUES (0, ?)",
                (RuleState(rule=edit.rule, activeSince=now).model_dump_json(),),
            )
            return
        check = rules.get(edit.id)
        if check is None:
            raise SourceError(SOURCE, "This rule no longer exists.", 404)
        if edit.action == "delete":
            db.execute("DELETE FROM events WHERE rule=?", (edit.id,))
            db.execute("DELETE FROM rules WHERE id=?", (edit.id,))
            return
        state = check.state
        if state.paused != (edit.action == "pause"):
            state.paused = edit.action == "pause"
            state.issue = None
            if not state.paused:
                state.activeSince = now
                state.checkedAt = None
                if isinstance(state.rule, FilingRule):
                    state.hasFilingBaseline = False
            check.save(db)

    def snapshot(
        self, now: datetime, edit: CreateAlert | ManageAlert | None = None
    ) -> AlertSnapshot:
        with self._open(write=edit is not None) as db:
            if edit:
                self._change(db, edit, now)
            rules = self._rules(db)
            history = [
                AlertEvent(
                    id=key,
                    rule=rules[rule_id].state.rule,
                    triggeredAt=datetime.fromisoformat(at),
                    reading=AlertReading.model_validate_json(reading),
                )
                for key, rule_id, at, reading in db.execute(
                    "SELECT id, rule, at, reading FROM events ORDER BY id DESC LIMIT ?",
                    (HISTORY,),
                )
            ]
            return AlertSnapshot(
                rules=[c.state.row(c.key, now) for c in rules.values()],
                history=history,
                limit=LIMIT,
                historyLimit=HISTORY,
                intervalMinutes=MINUTES,
            )
