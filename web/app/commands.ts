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
  ["g d", "Dashboard"],
  ["g w", "Watchlist"],
  ["g m", "Macro"],
  ["?", "Show shortcuts"],
  ["Esc", "Close, blur or return to dashboard"],
] as const;

export function commandHref(input: string) {
  const command = input.trim().toUpperCase();
  return command === "DASH" ? "/" : `/?cmd=${encodeURIComponent(command)}`;
}

const symbol = /^\^?[A-Z0-9][A-Z0-9.-]{0,18}(?:=[A-Z])?$/;

export function resolveCommand(input: string) {
  const command = input.trim().toUpperCase() || "DASH";
  const fn = functions.find((item) => item.code === command);
  if (fn) return fn;
  const parts = command.split(/\s+/);
  if (parts.length === 2 && parts[0] === "NEWS" && symbol.test(parts[1])) {
    return { code: "NEWS", label: `Headlines · ${parts[1]}` } as const;
  }
  if (symbol.test(command)) return { code: "SECURITY", label: command } as const;
  return { code: "UNKNOWN", label: "Not found" } as const;
}
