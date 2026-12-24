import type { PanelState } from "../lib/panel";

export function stamp(iso: string) {
  return (
    new Date(iso).toLocaleString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "UTC",
    }) + " UTC"
  );
}

type Props<T> = {
  title: string;
  actions?: React.ReactNode;
} & (
  | { state?: PanelState<T>; children: (data: T) => React.ReactNode }
  | { state?: Extract<PanelState<T>, { status: "empty" | "error" }>; children?: never }
);

export function Panel<T>({ title, state, children, actions }: Props<T>) {
  return (
    <section className="panel" aria-label={title} aria-busy={!state} data-status={state?.status}>
      <header className="panel-header">
        <h2>{title}</h2>
        {state && (
          <div className="panel-meta">
            <span>{state.source}</span> · <time dateTime={state.asOf}>{stamp(state.asOf)}</time>
            {state.status === "stale" && (
              <div role="status">
                Stale since <time dateTime={state.staleSince}>{stamp(state.staleSince)}</time>. {state.reason}
              </div>
            )}
          </div>
        )}
      </header>
      <div className="panel-body">
        {!state && (
          <div aria-label="Loading" className="skeleton">
            <i />
            <i />
            <i />
          </div>
        )}
        {state?.status === "empty" && <p className="message">{state.reason}</p>}
        {state?.status === "error" && (
          <div role="alert">
            <p className="message">{state.reason}</p>
            <button className="action" onClick={state.retry}>
              Retry
            </button>
          </div>
        )}
        {(state?.status === "ok" || state?.status === "stale") && children?.(state.data)}
        {actions}
      </div>
    </section>
  );
}
