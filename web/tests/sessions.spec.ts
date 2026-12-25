import { expect, test } from "@playwright/test";
import { dayFraction, sessionStates, zonedToUtc } from "../lib/sessions";

const byId = (now: string, viewer = "Europe/Berlin") =>
  Object.fromEntries(sessionStates(new Date(now), viewer).map((state) => [state.exchange.id, state]));

test("winter Monday: Frankfurt, London and New York overlap, Tokyo is done", () => {
  const states = byId("2026-01-05T14:45:00Z"); // Monday
  expect(states.frankfurt.status).toBe("open");
  expect(states.frankfurt.localTime).toBe("15:45");
  expect(states.london.status).toBe("open");
  expect(states["new-york"].status).toBe("open");
  expect(states["new-york"].localTime).toBe("09:45");
  expect(states.tokyo.status).toBe("closed");
  expect(states.tokyo.localTime).toBe("23:45");
  expect(states.frankfurt.nextChange).toEqual({ at: new Date("2026-01-05T16:30:00Z"), toOpen: false });
  expect(states.tokyo.nextChange).toEqual({ at: new Date("2026-01-06T00:00:00Z"), toOpen: true });
});

test("Tokyo lunch break is its own state, then the afternoon session opens", () => {
  expect(byId("2026-01-05T02:00:00Z").tokyo.status).toBe("open"); // 11:00 JST
  const lunch = byId("2026-01-05T03:00:00Z").tokyo; // 12:00 JST
  expect(lunch.status).toBe("lunch");
  expect(lunch.nextChange).toEqual({ at: new Date("2026-01-05T03:30:00Z"), toOpen: true });
  expect(byId("2026-01-05T06:29:00Z").tokyo.status).toBe("open"); // 15:29 JST
  expect(byId("2026-01-05T06:30:00Z").tokyo.status).toBe("closed"); // 15:30 close
});

test("weekend: every session reports weekend and next opens on Monday", () => {
  const states = byId("2026-01-03T15:00:00Z"); // Saturday
  for (const state of Object.values(states)) expect(state.status).toBe("weekend");
  expect(states.tokyo.nextChange.at).toEqual(new Date("2026-01-05T00:00:00Z"));
  expect(states.frankfurt.nextChange.at).toEqual(new Date("2026-01-05T08:00:00Z"));
  expect(states.london.nextChange.at).toEqual(new Date("2026-01-05T08:00:00Z"));
  expect(states["new-york"].nextChange.at).toEqual(new Date("2026-01-05T14:30:00Z"));
  // Sunday evening in Tokyo is already Monday there only after midnight JST.
  expect(byId("2026-01-04T14:00:00Z").tokyo.status).toBe("weekend"); // Sun 23:00 JST
});

test("DST gap weeks: the US moves first in spring, Europe first in autumn", () => {
  // Mon 9 Mar 2026: New York on EDT, Europe still on standard time.
  const spring = byId("2026-03-09T13:45:00Z");
  expect(spring["new-york"].status).toBe("open");
  expect(spring["new-york"].localTime).toBe("09:45");
  expect(spring["new-york"].nextChange.at).toEqual(new Date("2026-03-09T20:00:00Z"));
  expect(spring.frankfurt.localTime).toBe("14:45");
  expect(spring.london.localTime).toBe("13:45");
  // Mon 26 Oct 2026: Europe back on standard time, New York still on EDT.
  const autumn = byId("2026-10-26T13:45:00Z");
  expect(autumn["new-york"].status).toBe("open");
  expect(autumn["new-york"].localTime).toBe("09:45");
  expect(autumn.frankfurt.localTime).toBe("14:45");
  expect(autumn.london.localTime).toBe("13:45");
  // A week later New York is on EST and 13:45 UTC is before the open.
  const winter = byId("2026-11-02T13:45:00Z");
  expect(winter["new-york"].status).toBe("closed");
  expect(winter["new-york"].nextChange.at).toEqual(new Date("2026-11-02T14:30:00Z"));
});

test("summer: CEST and BST opens land an hour earlier in UTC", () => {
  const states = byId("2026-07-06T07:15:00Z"); // Monday
  expect(states.frankfurt.status).toBe("open");
  expect(states.frankfurt.localTime).toBe("09:15");
  expect(states.london.status).toBe("open");
  expect(states.london.localTime).toBe("08:15");
  expect(states.tokyo.status).toBe("closed");
  expect(states["new-york"].nextChange.at).toEqual(new Date("2026-07-06T13:30:00Z"));
});

test("the 24h band is drawn on the viewer's day, Tokyo in two segments", () => {
  const states = byId("2026-01-05T14:45:00Z", "Europe/Berlin"); // 15:45 in Berlin
  const frankfurt = states.frankfurt.band;
  expect(frankfurt).toHaveLength(1);
  expect(frankfurt[0].left).toBeCloseTo(9 / 24);
  expect(frankfurt[0].width).toBeCloseTo(8.5 / 24);
  expect(frankfurt[0].active).toBe(true);

  const tokyo = states.tokyo.band; // 01:00–03:30 and 04:30–07:30 Berlin time
  expect(tokyo).toHaveLength(2);
  expect(tokyo[0].left).toBeCloseTo(1 / 24);
  expect(tokyo[0].width).toBeCloseTo(2.5 / 24);
  expect(tokyo[1].left).toBeCloseTo(4.5 / 24);
  expect(tokyo[1].width).toBeCloseTo(3 / 24);
  expect(tokyo.every((segment) => !segment.active)).toBe(true);

  const newYork = states["new-york"].band; // 15:30–22:00 Berlin time
  expect(newYork).toHaveLength(1);
  expect(newYork[0].left).toBeCloseTo(15.5 / 24);
  expect(newYork[0].active).toBe(true);

  expect(dayFraction(new Date("2026-01-05T14:45:00Z"), "Europe/Berlin")).toBeCloseTo(15.75 / 24);
  expect(dayFraction(new Date("2026-01-05T14:45:00Z"), "UTC")).toBeCloseTo(14.75 / 24);
});

test("the ruler is civil time: DST transition days keep the tick scale", () => {
  // Berlin springs forward Sun 29 Mar 2026 and falls back Sun 25 Oct 2026.
  // Noon on the civil ruler is 50% on both days, not 11/23 or 13/25.
  expect(dayFraction(new Date("2026-03-29T10:00:00Z"), "Europe/Berlin")).toBeCloseTo(0.5);
  expect(dayFraction(new Date("2026-10-25T11:00:00Z"), "Europe/Berlin")).toBeCloseTo(0.5);
  // Frankfurt 09:00-17:30 sits on the 09 and 17:30 ticks the day after
  // each transition, exactly as on a normal day.
  for (const monday of ["2026-03-30T10:00:00Z", "2026-10-26T11:00:00Z"]) {
    const frankfurt = byId(monday).frankfurt.band;
    expect(frankfurt).toHaveLength(1);
    expect(frankfurt[0].left).toBeCloseTo(9 / 24);
    expect(frankfurt[0].width).toBeCloseTo(8.5 / 24);
  }
  // On New York's spring-forward Sunday (8 Mar 2026) Tokyo's Monday
  // 09:00 JST open is 20:00 civil time in New York: left 20/24, not the
  // elapsed 19/23 an elapsed-fraction ruler would draw.
  const tokyo = byId("2026-03-08T17:00:00Z", "America/New_York").tokyo.band;
  expect(tokyo).toHaveLength(2); // morning, then afternoon clipped at midnight
  expect(tokyo[0].left).toBeCloseTo(20 / 24);
  expect(tokyo[0].width).toBeCloseTo(2.5 / 24);
});

test("wall-clock conversion honours the transition days themselves", () => {
  // Berlin springs forward 29 Mar 2026; 09:00 that day is CEST (UTC+2).
  expect(zonedToUtc(2026, 3, 29, 9, 0, "Europe/Berlin")).toEqual(new Date("2026-03-29T07:00:00Z"));
  // New York springs forward 8 Mar 2026; 09:30 that day is EDT (UTC-4).
  expect(zonedToUtc(2026, 3, 8, 9, 30, "America/New_York")).toEqual(new Date("2026-03-08T13:30:00Z"));
  // Tokyo never moves.
  expect(zonedToUtc(2026, 7, 6, 9, 0, "Asia/Tokyo")).toEqual(new Date("2026-07-06T00:00:00Z"));
});
