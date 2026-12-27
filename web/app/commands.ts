import type { components } from "../lib/api";
import { symbolPattern } from "../lib/symbol";

export { symbolPattern };

export const functions = [
  { code: "DASH", label: "Dashboard" },
  { code: "WATCH", label: "Watchlist" },
  { code: "MACRO", label: "Macro" },
  { code: "NEWS", label: "Headlines" },
  { code: "EARN", label: "Earnings" },
  { code: "HELP", label: "Help" },
] as const;

export const shortcuts = [
  ["/ or Ctrl+K", "Focus the command bar"],
  ["↑ / ↓", "Move through suggestions"],
  ["Enter", "Open a ticker or function"],
  ["1 – 7", "Chart range: 1D, 1W, 1M, 6M, 1Y, 5Y, MAX"],
  ["← / →", "Inspect adjacent candles on a focused chart"],
  ["Home / End", "First or latest candle on a focused chart"],
  ["g d", "Dashboard"],
  ["g w", "Watchlist"],
  ["g m", "Macro"],
  ["Tab", "Watchlist: reach Add, Move, Remove, Export, Import"],
  ["?", "Show shortcuts"],
  ["Esc", "Close, blur or return to dashboard"],
] as const;

export function commandHref(input: string) {
  const command = input.trim().toUpperCase();
  return command === "DASH" ? "/" : `/?cmd=${encodeURIComponent(command)}`;
}

export function companyMatch(input: string, matches: components["schemas"]["Security"][]) {
  const term = input.trim().toUpperCase();
  if (matches.some((item) => item.symbol === term)) return;
  const normalize = (name: string) => name.toUpperCase().replace(/[.,]/g, "").replace(/\s+/g, " ").trim();
  const query = normalize(term);
  if (query.length < 3) return;
  return matches.find((item) => {
    const name = normalize(item.name ?? "");
    return name === query || name.startsWith(query + " ");
  })?.symbol;
}

export function resolveCommand(input: string) {
  const command = input.trim().toUpperCase() || "DASH";
  const fn = functions.find((item) => item.code === command);
  if (fn) return fn;
  const parts = command.split(/\s+/);
  if (parts.length === 2 && parts[0] === "NEWS" && symbolPattern.test(parts[1])) {
    return { code: "NEWS", label: `Headlines · ${parts[1]}`, symbol: parts[1] } as const;
  }
  if (symbolPattern.test(command)) return { code: "SECURITY", label: command } as const;
  return { code: "UNKNOWN", label: "Not found" } as const;
}
