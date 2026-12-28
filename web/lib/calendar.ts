import type { components } from "./api";

type Session = components["schemas"]["EarningsDate"]["session"];

const berlin = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function local(instant: number) {
  const parts = Object.fromEntries(berlin.formatToParts(instant).map(p => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, clock: `${parts.hour}:${parts.minute}` };
}

// ISO dates here are civil-day labels. Counting them in UTC avoids a 23/25-hour DST day.
const dayMs = 86_400_000;

export function windowDays(now: number) {
  const first = local(now).day;
  return [first, new Date(Date.parse(first) + 13 * dayMs).toISOString().slice(0, 10)];
}

export function eventTime(at: string, now: number, session?: Session) {
  const instant = Date.parse(at);
  const { day, clock } = at.length === 10 ? { day: at, clock: null } : local(instant);
  const days = (Date.parse(day) - Date.parse(local(now).day)) / dayMs;
  const minutes = Math.floor(instant / 60000) - Math.floor(now / 60000);
  // Yahoo's before/after markers describe a session, not a publication minute.
  const precise = clock && !session;
  if (days < 0 || (precise && minutes < 0)) return null;
  let countdown = days === 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${days} days`;
  if (precise && days === 0) {
    const hours = Math.floor(minutes / 60);
    countdown = !minutes ? "Due now" : `In ${hours ? `${hours} h ` : ""}${minutes % 60} min`;
  }
  return { day, clock, countdown, inWindow: days < 14 };
}
