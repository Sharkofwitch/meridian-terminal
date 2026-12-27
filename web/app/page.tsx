import Link from "next/link";
import { commandHref, functions, resolveCommand, shortcuts } from "./commands";
import { Macro } from "./Macro";
import { News } from "./News";
import { Panel } from "./Panel";
import { SessionStrip } from "./SessionStrip";
import { ShortcutList } from "./ShortcutList";
import { NearMatches, Security } from "./Security";
import { Watchlist } from "./Watchlist";

export default async function Page({ searchParams }: PageProps<"/">) {
  const { cmd } = await searchParams;
  const input = (Array.isArray(cmd) ? cmd[0] : cmd) ?? "";
  const command = resolveCommand(input);
  const { code, label } = command;
  if (code === "SECURITY") return <Security key={label} symbol={label} />;
  if (code === "UNKNOWN") return <NearMatches key={input} query={input.slice(0, 80)} />;
  const local = { source: "Meridian", asOf: new Date().toISOString() };
  const dashboard = code === "DASH";
  const watch = code === "WATCH";
  const macro = code === "MACRO";
  const help = code === "HELP";
  const directory = functions.filter((item) => item.code !== code);
  const links = (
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
  );

  return (
    <>
      <div className="page-title">
        <h1>{label}</h1>
        {dashboard ? <span>Personal terminal</span> : <Link href="/">Back to dashboard</Link>}
      </div>
      {dashboard && (
        <div className="dashboard-sessions">
          <SessionStrip />
        </div>
      )}
      <div className={macro ? "workspace macro-workspace" : "workspace"} data-view={code}>
        {dashboard && (
          <div className="grid gap-4">
            <Watchlist manage={false} />
            <Macro compact />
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
          </div>
        )}
        {watch && <Watchlist />}
        {macro && <Macro />}
        {code === "NEWS" && <News symbol={"symbol" in command ? command.symbol : undefined} />}
        {help && (
          <Panel title="Keyboard shortcuts" state={{ ...local, status: "ok", data: shortcuts }}>
            {(items) => <ShortcutList items={items} />}
          </Panel>
        )}
        {code === "EARN" && (
          <Panel title={label} state={{
            ...local, status: "empty", reason: "No earnings calendar is connected to this workspace.",
          }} />
        )}
        {dashboard ? <div className="grid gap-4"><News compact />{links}</div> : links}
      </div>
    </>
  );
}
