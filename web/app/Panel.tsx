import type { PanelState } from "../lib/panel";

export function stamp(iso: string) {
  if (iso.length === 10) {
    return new Date(iso).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" });
  }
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
  toolbar?: React.ReactNode;
  delay?: string;
  detail?: React.ReactNode;
  summary?: boolean;
} & (
  | { state?: PanelState<T>; children: (data: T) => React.ReactNode }
  | { state?: Extract<PanelState<T>, { status: "empty" | "error" }>; children?: never }
);

export function Panel<T>({ title, state, children, actions, toolbar, delay, detail, summary }: Props<T>) {
  const content = state && "data" in state ? children?.(state.data) : null;
  return (
    <section className="panel" aria-label={title} aria-busy={!state} data-status={state?.status}>
      <header className="panel-header">
        <h2>{title}</h2>
        {state && (
          <div className="panel-meta">
            {delay && <span className="delay">{delay} · </span>}
            <span>{state.source}</span><span className="meta-separator"> · </span>
            <time dateTime={state.asOf}>{stamp(state.asOf)}</time>
            {detail}
            {state.status === "stale" && (
              <div role="status">
                Stale since <time dateTime={state.staleSince}>{stamp(state.staleSince)}</time>. {state.reason}
                {state.retry && <button className="retry-link" onClick={state.retry}>Retry</button>}
              </div>
            )}
          </div>
        )}
        {summary && content}
      </header>
      {(!summary || !content) && <div className="panel-body">
        {toolbar}
        {!state && (
          <div role="progressbar" aria-label={`Loading ${title}`} className="skeleton">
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
        {content}
        {actions}
      </div>}
    </section>
  );
}
