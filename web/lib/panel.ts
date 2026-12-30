import type { components } from "./api";

type Stamp = Pick<components["schemas"]["Envelope_Health_"], "source" | "asOf">;

type PriceReading = { data: { delay: string } } | components["schemas"]["Failure"] | PanelState<{ delay: string }>;

export function priceDelay(readings: (PriceReading | undefined)[] = []) {
  const delays = new Set(readings.flatMap(item => item && "data" in item ? [item.data.delay] : []));
  if (delays.size < 2) return [...delays][0];
  return delays.has("End of day") ? "Delayed / end of day" : "Delayed · lag varies";
}

export function failureMessage(error: components["schemas"]["Problem"]) {
  const seconds = error.retryAfter;
  if (!seconds || error.code === "not_found") return error.message;
  if (seconds < 600) return `${error.message} Try again in ${seconds} s.`;
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  const wait = [
    days && `${days} d`, hours && `${hours} h`,
    minutes && `${minutes} min`, seconds % 60 && `${seconds % 60} s`,
  ].filter(Boolean).join(" ");
  return `${error.message} Try again in ${wait}.`;
}

export type PanelState<T> = Stamp &
  (
    | { status: "ok"; data: T; retry?: () => void }
    | { status: "stale"; data: T; reason: string; staleSince: string; retry?: () => void }
    | { status: "error"; reason: string; retry: () => void }
    | { status: "empty"; reason: string }
  );
