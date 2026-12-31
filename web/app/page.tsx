import Link from "./WorkspaceLink";
import { Alerts } from "./Alerts";
import { Calendar } from "./Calendar";
import { Comparison } from "./Comparison";
import { commandHref, functions, resolveCommand, shortcuts } from "./commands";
import { Filings } from "./Filings";
import { Macro } from "./Macro";
import { News } from "./News";
import { Panel } from "./Panel";
import { Portfolio } from "./Portfolio";
import { Screener } from "./Screener";
import { SessionStrip } from "./SessionStrip";
import { ShortcutList } from "./ShortcutList";
import { NearMatches, Security } from "./Security";
import { Watchlist } from "./Watchlist";

async function pageCommand({ searchParams }: PageProps<"/">) {
  const { cmd } = await searchParams;
  const input = ((Array.isArray(cmd) ? cmd[0] : cmd) ?? "").slice(0, 80).toWellFormed();
  return { input, command: resolveCommand(input) };
}

export async function generateMetadata(props: PageProps<"/">) {
  const { command } = await pageCommand(props);
  return { title: `${command.code === "UNKNOWN" ? "Search" : command.label} · Meridian` };
}

export default async function Page(props: PageProps<"/">) {
  const { input, command } = await pageCommand(props);
  const { code, label } = command;
  if (code === "SECURITY") return <Security key={label} symbol={label} />;
  if (code === "UNKNOWN") return <NearMatches key={input} query={input} />;
  const local = { source: "Meridian", asOf: new Date().toISOString() };
  const dashboard = code === "DASH";
  const watch = code === "WATCH";
  const macro = code === "MACRO";
  const help = code === "HELP";
  const directory = help ? [
    ...functions,
    { code: "NEWS NVDA", label: "Headlines for one ticker" },
    { code: "FILE MSFT", label: "Read a company’s SEC filings" },
    { code: "COMP AAPL MSFT 3M", label: "Compare two tickers over 1M, 3M or 1Y" },
    { code: "AAPL", label: "Quote, chart, filings and ratios" },
    { code: "$DASH", label: "Use $ for a ticker that shares a command" },
  ] : functions.filter(item => item.code !== code);
  const links = (
    <Panel title="Functions" state={{ ...local, status: "ok", data: directory }}>
      {(items) => (
        <nav aria-label="Functions">
          {help && <p className="command-guide">
            Enter a ticker or a company name such as Apple. Choose a listing with the arrow keys and Enter,
            or open a command below.
          </p>}
          {items.map((item) => (
            <Link className="function-row" key={item.code} href={commandHref(item.code)}
              aria-current={item.code === code ? "page" : undefined}>
              <code>{item.code}</code>
              <span>{item.label}</span>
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
        {code === "ALERT" && <Alerts />}
        {code === "PORT" && <Portfolio />}
        {code === "SCREEN" && <Screener />}
        {command.code === "FILE" && <Filings key={command.symbol} symbol={command.symbol} />}
        {command.code === "COMP" && <Comparison key={`${command.first},${command.second}`}
          first={command.first} second={command.second} range={command.range ?? "3m"}
          invalidAt={command.range ? undefined : local.asOf} />}
        {code === "CAL" && <Calendar />}
        {macro && <Macro />}
        {code === "NEWS" && <News symbol={"symbol" in command ? command.symbol : undefined} />}
        {help && links}
        {help && (
          <Panel title="Keyboard shortcuts" state={{ ...local, status: "ok", data: shortcuts }}>
            {(items) => <ShortcutList items={items} />}
          </Panel>
        )}
        {dashboard ? <div className="grid gap-4"><News compact />{links}</div> : !help && links}
      </div>
    </>
  );
}
