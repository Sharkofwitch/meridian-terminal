import type { components } from "../lib/api";
import { symbolPattern } from "../lib/symbol";

export { symbolPattern };

export const functions = [
  { code: "DASH", label: "Dashboard", key: "d" },
  { code: "WATCH", label: "Watchlist", key: "w" },
  { code: "PORT", label: "Portfolio", key: "p" },
  { code: "SCREEN", label: "Screener", key: "s" },
  { code: "MACRO", label: "Macro", key: "m" },
  { code: "CAL", label: "Calendar", key: "c" },
  { code: "NEWS", label: "Headlines", key: "n" },
  { code: "HELP", label: "Help", key: "h" },
] as const;

export const shortcuts = [
  ["/ or Ctrl+K", "Focus the command bar (⌘ K on Mac)"],
  ["↑ / ↓", "Move through suggestions"],
  ["Enter", "Open a ticker or function"],
  ...functions.map(item => [`g ${item.key}`, item.label] as const),
  ["1 – 7", "Chart range: 1D, 1W, 1M, 6M, 1Y, 5Y, MAX"],
  ["← / →", "Previous or next candle on a focused chart"],
  ["Home / End", "First or latest candle on a focused chart"],
  ["Tab / ⇧ Tab", "Move between controls, charts and ratio formulas"],
  ["Space", "Activate a focused button"],
  ["?", "Show shortcuts"],
  ["Esc", "Dismiss, leave a field or return to the dashboard"],
] as const;

// A listing can share a function code, e.g. DoorDash (DASH).
export function tickerCommand(symbol: string) {
  return functions.some(item => item.code === symbol) ? `$${symbol}` : symbol;
}

export function commandHref(input: string) {
  const command = input.trim().toUpperCase().toWellFormed();
  return command === "DASH" ? "/" : `/?cmd=${encodeURIComponent(command)}`;
}

export function companyMatch(input: string, matches: components["schemas"]["Security"][]) {
  const term = input.trim().toUpperCase();
  if (matches.some((item) => item.symbol === term)) return;
  const normalize = (name: string) => name.toUpperCase().replace(/[.,]/g, "").replace(/\s+/g, " ").trim();
  const query = normalize(term);
  if (query.length < 3) return;
  const match = matches.find((item) => {
    const name = normalize(item.name ?? "");
    return name === query || name.startsWith(query + " ");
  });
  if (match) return tickerCommand(match.symbol);
}

export function resolveCommand(input: string) {
  const command = input.trim().toUpperCase() || "DASH";
  const fn = functions.find((item) => item.code === command);
  if (fn) return fn;
  const parts = command.split(/\s+/);
  if (parts.length === 2 && parts[0] === "NEWS" && symbolPattern.test(parts[1])) {
    return { code: "NEWS", label: `Headlines · ${parts[1]}`, symbol: parts[1] } as const;
  }
  const symbol = command.replace(/^\$/, "");
  if (symbolPattern.test(symbol)) return { code: "SECURITY", label: symbol } as const;
  return { code: "UNKNOWN", label: "Not found" } as const;
}
