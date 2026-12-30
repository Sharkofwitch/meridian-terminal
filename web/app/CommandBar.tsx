"use client";

import Link, { focusWorkspace } from "./WorkspaceLink";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { commandHref, companyMatch, functions, resolveCommand, tickerCommand } from "./commands";
import { number, precision } from "../lib/format";
import { useMarket, value } from "../lib/useMarket";
import { stamp } from "./Panel";
import { ShortcutList } from "./ShortcutList";

type Option = { code: string; label: string; symbol?: string; exchange?: string | null };

function Suggestion({ option }: { option: Option }) {
  const quote = useMarket("quote", option.symbol ? `/${encodeURIComponent(option.symbol)}` : null, 300);
  const reading = value(quote);
  return (
    <>
      <code>{option.code}</code>
      <span>{option.label}{option.exchange && <small>{option.exchange}</small>}</span>
      {option.symbol && (
        <span className="preview" data-status={quote?.status}>
          {reading ? (
            <>
              {number(reading.price, false, precision(reading.price))} {reading.currency}
              <small>{quote?.status === "stale" && "Stale · "}{reading.delay}</small>
              <small>{reading.source} · {stamp(reading.asOf)}</small>
            </>
          ) : quote ? "Price unavailable" : "Checking price…"}
        </span>
      )}
    </>
  );
}

export function CommandBar() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const [dark, setDark] = useState(false);
  const term = query.trim().toUpperCase().toWellFormed();
  const intent = resolveCommand(term);
  const lookup = intent.code === "SECURITY" ? intent.label : term;
  const search = useMarket("search",
    focused && lookup.length >= 2 && (intent.code === "SECURITY" || intent.code === "UNKNOWN")
      ? `?q=${encodeURIComponent(lookup)}` : null, 280);
  const matches = value(search)?.results ?? [];
  const options: Option[] = functions.filter(item => item.code.startsWith(term))
    .map(({ code, label }) => ({ code, label }));
  if ((intent.code === "NEWS" || intent.code === "COMP" || intent.code === "FILE") && term !== intent.code) {
    options.push({ code: term, label: intent.label });
  }
  for (const match of matches.slice(0, 3)) {
    const code = tickerCommand(match.symbol);
    if (!options.some(item => item.code === code)) {
      options.push({ code, label: match.name ?? match.symbol, symbol: match.symbol, exchange: match.exchange });
    }
  }
  const expanded = focused && options.length > 0;

  useEffect(() => {
    if (active >= 0) document.getElementById(`option-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const open = useCallback((command: string) => {
    if (command === "FILE") {
      const current = resolveCommand(new URLSearchParams(location.search).get("cmd") ?? "");
      if (current.code === "SECURITY") command = `FILE ${current.label}`;
    }
    focusWorkspace();
    setQuery("");
    router.push(commandHref(command));
  }, [router]);

  function showShortcuts() {
    const sheet = dialog.current;
    if (!sheet) return;
    sheet.showModal();
    sheet.scrollTop = 0;
  }

  useEffect(() => {
    let prefixUntil = 0;
    function onKey(event: KeyboardEvent) {
      if (event.isComposing || dialog.current?.open || event.altKey || event.defaultPrevented) return;
      const key = event.key.toLowerCase();
      const ctrl = event.ctrlKey || event.metaKey;
      const editing = event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement;
      if ((ctrl && key === "k") || (!editing && !ctrl && key === "/")) {
        event.preventDefault();
        prefixUntil = 0;
        input.current?.focus();
        input.current?.select();
      } else if (key === "escape" && event.target instanceof HTMLSelectElement) {
        event.target.blur();
      } else if (!editing && !ctrl) {
        if (key === "?") showShortcuts();
        if (key === "escape") open("DASH");
        if (key === "e" && !event.repeat && !event.shiftKey) {
          document.querySelector<HTMLButtonElement>('#workspace button[aria-keyshortcuts="e"]')?.click();
        }
        if (performance.now() < prefixUntil) {
          const target = functions.find(item => item.key === key);
          if (target) open(target.code);
        }
        prefixUntil = key === "g" ? performance.now() + 1200 : 0;
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <header className="command-bar">
        <div className="command-inner">
          <Link className="brand" href="/">
            Meridian
          </Link>
          <form
            className="command-form"
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              if (term || active >= 0) open(options[active]?.code ?? companyMatch(term, matches) ?? term);
            }}
          >
            <svg className="search-icon" viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m16 16 5 5" />
            </svg>
            <input
              ref={input}
              role="combobox"
              aria-keyshortcuts="/ Control+k Meta+k"
              name="cmd"
              aria-label="Command"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={80}
              placeholder="Ticker, company or command"
              aria-autocomplete="list"
              aria-expanded={expanded}
              aria-controls={expanded ? "options" : undefined}
              aria-activedescendant={expanded && options[active] ? `option-${active}` : undefined}
              value={query}
              onFocus={event => {
                previous.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
                setFocused(true);
              }}
              onBlur={() => {
                setFocused(false);
                setActive(-1);
              }}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(-1);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  setQuery("");
                  input.current?.blur();
                  previous.current?.focus();
                }
                if (!options.length || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === "ArrowDown" ? active + 1 : (active < 0 ? 0 : active) - 1;
                setActive((next + options.length) % options.length);
              }}
            />
            <kbd className="command-hint">/</kbd>
            {focused && (expanded || search) && (
              <div className="command-options">
                {expanded && (
                  <ul id="options" role="listbox" aria-label="Suggestions">
                    {options.map((option, i) => (
                      <li
                        role="option"
                        key={option.code}
                        id={`option-${i}`}
                        aria-selected={active === i}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => open(option.code)}
                      >
                        <Suggestion option={option} />
                      </li>
                    ))}
                  </ul>
                )}
                {search && (
                  <p role="status" className="search-note">
                    {search.status === "error" ? `Search unavailable. ${search.reason} Try a ticker. ` :
                      search.status === "stale" ? `Stale search. ${search.reason} ` : !matches.length ? "No listings found. " : ""}
                    {search.source} · {stamp(search.asOf)}
                  </p>
                )}
              </div>
            )}
          </form>
          <div className="flex items-center gap-1">
            <button
              aria-label="Show shortcuts"
              aria-haspopup="dialog"
              aria-keyshortcuts="?"
              className="icon-button"
              onClick={event => { event.currentTarget.focus(); showShortcuts(); }}
            >
              ?
            </button>
            <button
              aria-label={`Switch to ${dark ? "light" : "dark"} theme`}
              className="icon-button"
              onClick={() => {
                document.documentElement.dataset.theme = dark ? "light" : "dark";
                setDark(!dark);
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                {dark ? (
                  <>
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1" />
                  </>
                ) : (
                  <path d="M20 15.3A8.8 8.8 0 0 1 8.7 4 8.8 8.8 0 1 0 20 15.3Z" />
                )}
              </svg>
            </button>
          </div>
        </div>
      </header>
      <dialog ref={dialog} aria-labelledby="shortcuts-title" className="shortcuts">
        <div className="shortcut-header">
          <h2 id="shortcuts-title">Keyboard shortcuts</h2>
          <button className="action" onClick={() => dialog.current?.close()}>Close</button>
        </div>
        <ShortcutList />
      </dialog>
    </>
  );
}
