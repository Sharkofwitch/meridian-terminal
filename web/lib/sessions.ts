/**
 * Regular exchange sessions as a pure function of an instant.
 *
 * Hours are each exchange's regular cash session in its own local time,
 * Monday to Friday. Holidays and early closes are deliberately not
 * modelled; the UI labels that limit where the strip appears.
 * All conversions go through IANA time zones, so daylight saving in
 * Frankfurt, London and New York is handled by the platform tz database.
 */

export type SessionWindow = { open: string; close: string }; // "HH:MM" exchange-local

export type Exchange = {
  id: string;
  city: string;
  name: string;
  timeZone: string;
  windows: SessionWindow[];
};

export const exchanges: Exchange[] = [
  {
    id: "tokyo",
    city: "Tokyo",
    name: "TSE",
    timeZone: "Asia/Tokyo",
    windows: [
      { open: "09:00", close: "11:30" },
      { open: "12:30", close: "15:30" },
    ],
  },
  {
    id: "frankfurt",
    city: "Frankfurt",
    name: "Xetra",
    timeZone: "Europe/Berlin",
    windows: [{ open: "09:00", close: "17:30" }],
  },
  {
    id: "london",
    city: "London",
    name: "LSE",
    timeZone: "Europe/London",
    windows: [{ open: "08:00", close: "16:30" }],
  },
  {
    id: "new-york",
    city: "New York",
    name: "NYSE",
    timeZone: "America/New_York",
    windows: [{ open: "09:30", close: "16:00" }],
  },
];

export type SessionStatus = "open" | "lunch" | "closed" | "weekend";

export type BandSegment = {
  /** Fraction of the viewer's local day, 0..1. */
  left: number;
  width: number;
  /** This segment is the one in progress right now. */
  active: boolean;
};

export type SessionState = {
  exchange: Exchange;
  status: SessionStatus;
  /** Exchange-local clock, "HH:MM". */
  localTime: string;
  /** Exchange-local UTC offset right now, e.g. UTC+9, UTC+2, UTC-4. */
  zoneLabel: string;
  /** Next regular open or close after `now`. */
  nextChange: { at: Date; toOpen: boolean };
  /** Today's session windows clipped to the viewer's local day. */
  band: BandSegment[];
};

type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string) {
  let cached = formatters.get(timeZone);
  if (!cached) {
    cached = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timeZone, cached);
  }
  return cached;
}

function zonedParts(instant: Date, timeZone: string): ZonedParts {
  const parts = Object.fromEntries(
    formatter(timeZone).formatToParts(instant).map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: parts.year, month: parts.month, day: parts.day,
    hour: parts.hour % 24, minute: parts.minute, second: parts.second,
  };
}

/** UTC instant of a wall-clock time in `timeZone` (DST-aware, two-pass). */
export function zonedToUtc(
  year: number, month: number, day: number, hour: number, minute: number, timeZone: string,
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let instant = guess;
  for (let pass = 0; pass < 2; pass++) {
    const parts = zonedParts(new Date(instant), timeZone);
    const seen = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    instant += guess - seen;
  }
  return new Date(instant);
}

function minutesOf(clock: string) {
  const [hour, minute] = clock.split(":").map(Number);
  return hour * 60 + minute;
}

/** Weekday of a calendar date: 0 Sunday .. 6 Saturday. */
function weekday(year: number, month: number, day: number) {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function isWeekday(year: number, month: number, day: number) {
  const dayOfWeek = weekday(year, month, day);
  return dayOfWeek >= 1 && dayOfWeek <= 5;
}

/** Calendar date `offset` days from the given one. */
function shiftDate(year: number, month: number, day: number, offset: number) {
  const date = new Date(Date.UTC(year, month - 1, day + offset));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

type Interval = { start: Date; end: Date };

/** Session intervals (UTC) for exchange-local dates around `anchor`. */
function intervalsAround(exchange: Exchange, anchor: Date, daysBefore: number, daysAfter: number): Interval[] {
  const local = zonedParts(anchor, exchange.timeZone);
  const intervals: Interval[] = [];
  for (let offset = -daysBefore; offset <= daysAfter; offset++) {
    const date = shiftDate(local.year, local.month, local.day, offset);
    if (!isWeekday(date.year, date.month, date.day)) continue;
    for (const window of exchange.windows) {
      const open = minutesOf(window.open);
      const close = minutesOf(window.close);
      intervals.push({
        start: zonedToUtc(date.year, date.month, date.day, Math.floor(open / 60), open % 60, exchange.timeZone),
        end: zonedToUtc(date.year, date.month, date.day, Math.floor(close / 60), close % 60, exchange.timeZone),
      });
    }
  }
  return intervals.sort((a, b) => a.start.getTime() - b.start.getTime());
}

function statusAt(exchange: Exchange, now: Date): SessionStatus {
  const local = zonedParts(now, exchange.timeZone);
  if (!isWeekday(local.year, local.month, local.day)) return "weekend";
  const minutes = local.hour * 60 + local.minute;
  const windows = exchange.windows.map((window) => [minutesOf(window.open), minutesOf(window.close)] as const);
  if (windows.some(([open, close]) => minutes >= open && minutes < close)) return "open";
  if (windows.length > 1 && minutes >= windows[0][1] && minutes < windows[1][0]) return "lunch";
  return "closed";
}

function zoneLabel(now: Date, timeZone: string) {
  // ICU abbreviations vary by runtime (JST vs GMT+9); the offset is exact.
  const local = zonedParts(now, timeZone);
  const seen = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
  const offsetMinutes = Math.round((seen - now.getTime()) / 60000);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  const minutes = abs % 60;
  return `UTC${sign}${Math.floor(abs / 60)}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}`;
}

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * Session states for `now`, with each exchange's windows drawn on the
 * viewer's local day (`viewerTimeZone`, defaults to the runtime zone).
 */
/**
 * Civil minutes of an instant on the viewer's ruler: the viewer's
 * calendar date relative to `today`, times 1440, plus wall-clock time.
 * The ruler is civil time (ticks at 00/06/12/18/24), so geometry must
 * be civil too — an elapsed fraction would put noon at 11/23 or 13/25
 * on DST transition days and drift every band off its tick. The
 * repeated autumn hour maps onto itself, as it does on a wall clock.
 */
function civilMinutes(instant: Date, viewer: string, today: ZonedParts): number {
  const parts = zonedParts(instant, viewer);
  const days =
    (Date.UTC(parts.year, parts.month - 1, parts.day) -
      Date.UTC(today.year, today.month - 1, today.day)) / 86_400_000;
  return days * 1440 + parts.hour * 60 + parts.minute + parts.second / 60;
}

export function sessionStates(now: Date, viewerTimeZone?: string): SessionState[] {
  const viewer = viewerTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = zonedParts(now, viewer);

  return exchanges.map((exchange) => {
    const local = zonedParts(now, exchange.timeZone);
    const intervals = intervalsAround(exchange, now, 2, 8);
    const active = intervals.find((interval) => now >= interval.start && now < interval.end);
    const nextStart = intervals.find((interval) => interval.start > now);
    const nextChange = active
      ? { at: active.end, toOpen: false }
      : { at: nextStart!.start, toOpen: true };
    const band: BandSegment[] = [];
    for (const interval of intervals) {
      const start = Math.max(civilMinutes(interval.start, viewer, today), 0);
      const end = Math.min(civilMinutes(interval.end, viewer, today), 1440);
      if (end <= start) continue;
      band.push({
        left: start / 1440,
        width: (end - start) / 1440,
        active: interval === active,
      });
    }
    return {
      exchange,
      status: statusAt(exchange, now),
      localTime: `${pad(local.hour)}:${pad(local.minute)}`,
      zoneLabel: zoneLabel(now, exchange.timeZone),
      nextChange,
      band,
    };
  });
}

/** Now on the viewer's civil ruler, 0..1: noon is 0.5 every day. */
export function dayFraction(now: Date, viewerTimeZone?: string): number {
  const viewer = viewerTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = zonedParts(now, viewer);
  return Math.min(1, Math.max(0, civilMinutes(now, viewer, today) / 1440));
}
