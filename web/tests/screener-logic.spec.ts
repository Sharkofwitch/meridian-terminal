import { expect, test } from "@playwright/test";
import { filterRows, parseRange, sortRows } from "../lib/screener";
import { snapshot } from "./screener";

const rows = snapshot().data.rows;
const symbols = (results: typeof rows) => results.map(row => row.symbol);

test("ranges accept signed decimals, preserve zero and reject malformed or reversed bounds", () => {
  expect(parseRange(" -1,5 ", "0")).toEqual({ min: -1.5, max: 0 });
  expect(parseRange(".5", "")).toEqual({ min: 0.5 });
  expect(parseRange("", "12")).toEqual({ max: 12 });
  for (const [low, high] of [["", ""], ["2", "1"], ["1e5", ""], ["x", "4"], ["", "Infinity"], ["0x1", ""]]) {
    expect(parseRange(low, high)).toBeNull();
  }
});

test("filters intersect inclusively in displayed units and never invent a value for a gap", () => {
  expect(filterRows(rows, {})).toEqual(rows);
  expect(symbols(filterRows(rows, { price: { min: 45.8 }, pe: { max: 20 }, changePct: { min: -1.2 } })))
    .toEqual(["ALFA", "ELM"]);
  expect(symbols(filterRows(rows, { marketCap: { min: 118, max: 118 } }))).toEqual(["ELM"]);
  expect(symbols(filterRows(rows, { dividendYield: { max: 0 }, netDebtEbitda: { max: 0 } }))).toEqual(["BETA"]);
  expect(filterRows(rows, { pe: { max: 0 } })).toEqual([]);
  expect(symbols(filterRows(rows, {
    fromHigh: { min: -5 }, fromLow: { min: 40 }, rsi: { min: 65 },
    netMargin: { min: 25 }, revenueCagr: { min: 13 },
  }))).toEqual(["CEDR"]);
});

test("both directions sort numerically with missing last and ticker tie-breaks, without mutation", () => {
  const shuffled = rows.slice().reverse();
  expect(symbols(sortRows(shuffled, "pe", "ascending"))).toEqual(["ALFA", "ELM", "CEDR", "PINE", "BETA"]);
  expect(symbols(sortRows(shuffled, "pe", "descending"))).toEqual(["PINE", "CEDR", "ALFA", "ELM", "BETA"]);
  expect(symbols(sortRows(shuffled, "price", "ascending"))[0]).toBe("BETA");
  expect(symbols(sortRows(rows, "symbol", "descending"))).toEqual(symbols(shuffled));
  expect(rows).toEqual(snapshot().data.rows);
  expect(shuffled).toEqual(rows.slice().reverse());
});
