import type { components } from "./api";

export type Row = components["schemas"]["ScreenRow"];
export const metrics = {
  price: { title: "Price", short: "Price", unit: "USD" },
  changePct: { title: "Day change", short: "Day", unit: "%" },
  marketCap: { title: "Market cap", short: "Cap", unit: "USD bn" },
  pe: { title: "P/E", short: "P/E", unit: "×" },
  dividendYield: { title: "Dividend yield", short: "Yield", unit: "%" },
  fromHigh: { title: "From 52-week high", short: "vs 52w high", unit: "%" },
  fromLow: { title: "From 52-week low", short: "vs 52w low", unit: "%" },
  rsi: { title: "RSI 14", short: "RSI 14", unit: "" },
  netMargin: { title: "Net margin", short: "Net margin", unit: "%" },
  revenueCagr: { title: "Revenue CAGR, 5y", short: "5y rev CAGR", unit: "%" },
  netDebtEbitda: { title: "Net debt/EBITDA", short: "Net debt/EBITDA", unit: "×" },
} as const;
export type Metric = keyof typeof metrics;
export const fields = Object.keys(metrics) as Metric[];
export type SortKey = "symbol" | Metric;
export type Direction = "ascending" | "descending";
type Range = { min?: number; max?: number };
export type Filters = Partial<Record<Metric, Range>>;

export function reading({ market, facts }: Row, key: Metric) {
  if (key === "marketCap" || key === "pe" || key === "netMargin" || key === "revenueCagr" || key === "netDebtEbitda") {
    const value = "data" in facts ? facts.data[key] : null;
    return key === "marketCap" && value !== null ? value / 1e9 : value;
  }
  return "data" in market ? market.data[key] : null;
}

export function parseRange(low: string, high: string): Range | null {
  const range: Range = {};
  for (const bound of ["min", "max"] as const) {
    const text = (bound === "min" ? low : high).trim().replace(",", ".");
    if (!text) continue;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text) || !Number.isFinite(Number(text))) return null;
    range[bound] = Number(text);
  }
  if (range.min === undefined && range.max === undefined) return null;
  return (range.min ?? -Infinity) <= (range.max ?? Infinity) ? range : null;
}

export function filterRows(rows: Row[], filters: Filters) {
  return rows.filter(row => fields.every(key => {
    const range = filters[key];
    if (!range) return true;
    const value = reading(row, key);
    return value !== null && value >= (range.min ?? -Infinity) && value <= (range.max ?? Infinity);
  }));
}

export function sortRows(rows: Row[], key: SortKey, direction: Direction) {
  const sign = direction === "ascending" ? 1 : -1;
  return rows.toSorted((a, b) => {
    const ticker = a.symbol.localeCompare(b.symbol);
    if (key === "symbol") return sign * ticker;
    const left = reading(a, key), right = reading(b, key);
    if (left === right) return ticker;
    if (left === null) return 1;
    if (right === null) return -1;
    return sign * (left - right);
  });
}
