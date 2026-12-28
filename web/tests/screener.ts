import type { components } from "../lib/api";

type Schema = components["schemas"];
const reading = {
  source: "Sample prices", asOf: "2026-03-09T15:40:00Z",
  expiresAt: "2030-01-01T00:00:00Z", stale: false, refreshing: false,
};

function row(symbol: string, name: string, price: number, changePct: number, cap: number,
  pe: number | null, dividendYield: number, fromHigh: number, fromLow: number, rsi: number,
  netMargin: number, revenueCagr: number, netDebtEbitda: number): Schema["ScreenRow"] {
  return {
    symbol,
    market: { ...reading, data: {
      symbol, name, source: reading.source, asOf: reading.asOf, delay: "Delayed · lag varies",
      currency: "USD", price, change: price * changePct / (100 + changePct), changePct,
      dividendYield, fromHigh, fromLow, rsi, lastSplit: null, splitsFrom: "2024-03-11",
    } },
    facts: { ...reading, source: "Sample filings", asOf: "2026-02-11", data: {
      fiscalEnd: "2025-12-31", marketCap: cap * 1e9, pe, netMargin, revenueCagr, netDebtEbitda,
    } },
  };
}

export function snapshot(): Schema["MarketResponse_ScreenerSnapshot_"] {
  return {
    ...reading, source: "Sample prices + Sample filings · assembled", data: { rows: [
      row("ALFA", "Alder Instruments", 100, -1.2, 34, 20, 2.4, -12, 8, 41, 12, 6, 0.6),
      row("BETA", "Birch Systems", 9.5, 0, 5.3, null, 0, -38, 6.5, 32, -4, 18, -0.5),
      row("CEDR", "Cedar Networks", 125.75, 2.5, 1045, 30, 0.85, -3.2, 48, 65, 26, 13, 1.4),
      row("ELM", "Elm Consumer", 45.8, 0.3, 118, 20, 3.2, -15.1, 21, 54, 18, -2, 2.1),
      row("PINE", "Pine Research", 287.03, -0.6, 373, 42, 0.24, -4.8, 39, 57, 14, 11, 0.2),
    ] },
  };
}
