import { expect, test } from "@playwright/test";
import { eventTime, windowDays } from "../lib/calendar";
import { resolveCommand, tickerCommand } from "../app/commands";

test("CAL wins the bare command; $CAL and EARN still select listings", () => {
  expect(resolveCommand("cal").code).toBe("CAL");
  expect(tickerCommand("CAL")).toBe("$CAL");
  expect(resolveCommand("$CAL")).toMatchObject({ code: "SECURITY", label: "CAL" });
  expect(resolveCommand("EARN").code).toBe("SECURITY");
});

test("Berlin hours use the offset at each event, including the US/EU transition gaps", () => {
  for (const [at, clock] of [
    ["2027-03-05T08:30:00-05:00", "14:30"],
    ["2027-03-17T14:00:00-04:00", "19:00"],
    ["2027-04-02T08:30:00-04:00", "14:30"],
    ["2027-10-28T14:15:00+02:00", "14:15"],
    ["2027-11-05T08:30:00-04:00", "13:30"],
    ["2027-11-10T08:30:00-05:00", "14:30"],
  ]) {
    expect(eventTime(at, Date.parse(at) - 60_000)).toMatchObject({ clock, countdown: "In 1 min" });
  }
});

test("14 Berlin dates survive 23 and 25 hour days, leap days and the year boundary", () => {
  expect(windowDays(Date.parse("2027-03-26T22:59Z"))).toEqual(["2027-03-26", "2027-04-08"]);
  expect(windowDays(Date.parse("2027-10-29T22:00Z"))).toEqual(["2027-10-30", "2027-11-12"]);
  expect(windowDays(Date.parse("2028-02-28T23:10Z"))).toEqual(["2028-02-29", "2028-03-13"]);
  const now = Date.parse("2026-12-18T23:05Z");
  expect(windowDays(now)).toEqual(["2026-12-19", "2027-01-01"]);
  expect(eventTime("2027-01-01T17:59:00-05:00", now)).toMatchObject({
    day: "2027-01-01", clock: "23:59", inWindow: true, countdown: "In 13 days",
  });
  expect(eventTime("2027-01-01T18:00:00-05:00", now)).toMatchObject({
    day: "2027-01-02", clock: "00:00", inWindow: false,
  });
});

test("dates and market sessions never acquire a minute countdown; expired instants drop out", () => {
  const now = Date.parse("2027-01-06T14:10Z");
  expect(eventTime("2027-01-06", now)).toMatchObject({ day: "2027-01-06", clock: null, countdown: "Today" });
  expect(eventTime("2027-01-05", now)).toBeNull();
  const anchor = "2027-01-06T08:30:00-05:00";
  expect(eventTime(anchor, now, "BMO")).toMatchObject({ countdown: "Today" });
  expect(eventTime(anchor, now)).toBeNull();
  expect(eventTime("2027-01-06T14:10Z", now)).toMatchObject({ countdown: "Due now" });
  expect(eventTime("2027-01-06T16:04Z", now)).toMatchObject({ countdown: "In 1 h 54 min" });
  expect(eventTime("2027-01-07", now)).toMatchObject({ countdown: "Tomorrow" });
});
