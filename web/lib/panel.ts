import type { components } from "./api";

type Stamp = Pick<components["schemas"]["Envelope_Health_"], "source" | "asOf">;

export function failureMessage(error: components["schemas"]["Problem"]) {
  return error.message + (error.retryAfter && error.code !== "not_found"
    ? ` Try again in ${error.retryAfter} s.` : "");
}

export type PanelState<T> = Stamp &
  (
    | { status: "ok"; data: T; retry?: () => void }
    | { status: "stale"; data: T; reason: string; staleSince: string; retry?: () => void }
    | { status: "error"; reason: string; retry: () => void }
    | { status: "empty"; reason: string }
  );
