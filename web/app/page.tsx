import Link from "next/link";
import { commandHref, functions, resolveCommand, shortcuts } from "./commands";
import { Panel } from "./Panel";
import { ShortcutList } from "./ShortcutList";

export default async function Page({ searchParams }: PageProps<"/">) {
  const { cmd } = await searchParams;
  const input = (Array.isArray(cmd) ? cmd[0] : cmd) ?? "";
  const { code, label } = resolveCommand(input);
  const local = { source: "Meridian", asOf: new Date().toISOString() };
  const messages = {
    WATCH: "No symbols are saved to this watchlist.",
    MACRO: "No economic data source is connected to this workspace.",
    NEWS: "No news feed is connected to this workspace.",
    EARN: "No earnings calendar is connected to this workspace.",
    UNKNOWN: `“${input.slice(0, 80)}” doesn’t match a ticker or command.`,
    SECURITY: `No quote or history for ${label} is loaded in this session.`,
  };
  const dashboard = code === "DASH";
  const help = code === "HELP";
  const directory = functions.filter((item) => item.code !== code);

  return (
    <>
      <div className="page-title">
        <h1>{label}</h1>
        {dashboard ? <span>Personal terminal</span> : <Link href="/">Back to dashboard</Link>}
      </div>
      <div className="workspace">
        {dashboard && (
          <div className="grid gap-4">
            <Panel
              title="Securities"
              state={{ ...local, status: "empty", reason: "Enter a ticker to open a security." }}
              actions={
                <div className="flex flex-wrap gap-2">
                  {["AAPL", "MSFT", "SAP.DE", "^GSPC"].map((ticker) => (
                    <Link className="action" key={ticker} href={commandHref(ticker)}>
                      <code>{ticker}</code>
                    </Link>
                  ))}
                </div>
              }
            />
            <Panel title="Watchlist" state={{ ...local, status: "empty", reason: messages.WATCH }} />
          </div>
        )}
        {help && (
          <Panel title="Keyboard shortcuts" state={{ ...local, status: "ok", data: shortcuts }}>
            {(items) => <ShortcutList items={items} />}
          </Panel>
        )}
        {!dashboard && !help && (
          <Panel
            title={code === "SECURITY" ? "Quote & chart" : label}
            state={{ ...local, status: "empty", reason: messages[code] }}
          />
        )}
        <Panel title="Functions" state={{ ...local, status: "ok", data: directory }}>
          {(items) => (
            <nav aria-label="Functions">
              {items.map((item) => (
                <Link className="function-row" key={item.code} href={commandHref(item.code)}>
                  <code>{item.code}</code>
                  <span>{help && item.code === "NEWS" ? "Headlines · NEWS NVDA" : item.label}</span>
                  <span aria-hidden="true">→</span>
                </Link>
              ))}
            </nav>
          )}
        </Panel>
      </div>
    </>
  );
}
