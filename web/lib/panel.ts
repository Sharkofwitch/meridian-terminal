import type { components } from "./api";

type Stamp = Pick<components["schemas"]["Envelope_Health_"], "source" | "asOf">;

export type PanelState<T> = Stamp &
  (
    | { status: "ok"; data: T }
    | { status: "stale"; data: T; reason: string; staleSince: string }
    | { status: "error"; reason: string; retry: () => void }
    | { status: "empty"; reason: string }
  );
