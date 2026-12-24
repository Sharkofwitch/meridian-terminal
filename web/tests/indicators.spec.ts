import { expect, test } from "@playwright/test";
import { ema, macd, rsi, sma } from "../lib/indicators";

test("moving averages require a full window and EMA uses the simple mean seed", () => {
  const closes = [2, 8, 5, 11, 2];
  expect(sma(closes, 3)).toEqual([null, null, 5, 8, 6]);
  expect(ema(closes, 3)).toEqual([null, null, 5, 8, 5]);
  for (const indicator of [sma, ema, rsi]) {
    expect(indicator(closes, 50)).toEqual(Array(5).fill(null));
  }
});

test("RSI uses Wilder smoothing and handles flat or one-sided series", () => {
  const values = rsi([10, 12, 11, 14, 12, 12], 3);
  expect(values.slice(0, 3)).toEqual([null, null, null]);
  expect(values[3]).toBeCloseTo((100 * 5) / 6);
  expect(values[4]).toBeCloseTo((100 * 10) / 18);
  expect(values[5]).toBeCloseTo((100 * 10) / 18);
  for (const step of [-1, 0, 1]) {
    const closes = Array.from({ length: 20 }, (_, i) => 100 + i * step);
    expect(rsi(closes, 14).at(-1)).toBe(50 + step * 50);
  }
});

test("MACD starts at close 26, signal at 34, with a known price shock on 35", () => {
  const closes = Array.from({ length: 34 }, (_, i) => i + 1);
  const lines = macd([...closes, 45]);
  expect(lines.macd[24]).toBeNull();
  expect(lines.macd[25]).toBeCloseTo(7);
  expect(lines.signal[32]).toBeNull();
  expect(lines.signal[33]).toBeCloseTo(7);
  expect(lines.histogram[33]).toBeCloseTo(0);
  const shock = 10 * (2 / 13 - 2 / 27);
  expect(lines.macd[34]).toBeCloseTo(7 + shock);
  expect(lines.signal[34]).toBeCloseTo(7 + shock / 5);
  expect(lines.histogram[34]).toBeCloseTo(shock * 0.8);
  expect(macd([1]).histogram).toEqual([null]);
});
