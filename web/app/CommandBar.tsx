"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { commandHref, functions } from "./commands";
import { ShortcutList } from "./ShortcutList";

export function CommandBar() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const [dark, setDark] = useState(false);
  const options = functions.filter((item) => item.code.startsWith(query.trim().toUpperCase()));
  const expanded = focused && options.length > 0;

  function open(command: string) {
    input.current?.blur();
    setQuery("");
    setActive(-1);
    router.push(commandHref(command));
  }

  useEffect(() => {
    let prefixUntil = 0;
    function onKey(event: KeyboardEvent) {
      if (event.isComposing || dialog.current?.open || event.altKey || event.defaultPrevented) return;
      const key = event.key.toLowerCase();
      const ctrl = event.ctrlKey || event.metaKey;
      const editing = event.target instanceof HTMLInputElement;
      if ((ctrl && key === "k") || (!editing && !ctrl && key === "/")) {
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
      } else if (!editing && !ctrl) {
        if (key === "?") dialog.current?.showModal();
        if (key === "escape") router.push("/");
        if (performance.now() < prefixUntil) {
          const target = new Map([
            ["d", "DASH"],
            ["w", "WATCH"],
            ["m", "MACRO"],
          ]).get(key);
          if (target) router.push(commandHref(target));
        }
        prefixUntil = key === "g" ? performance.now() + 1200 : 0;
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [router]);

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
              if (query.trim() || active >= 0) open(options[active]?.code ?? query);
            }}
          >
            <svg className="search-icon" viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m16 16 5 5" />
            </svg>
            <input
              ref={input}
              role="combobox"
              name="cmd"
              aria-label="Command"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={80}
              placeholder="Ticker or command"
              aria-autocomplete="list"
              aria-expanded={expanded}
              aria-controls={expanded ? "options" : undefined}
              aria-activedescendant={expanded && options[active] ? `option-${active}` : undefined}
              value={query}
              onFocus={() => setFocused(true)}
              onBlur={() => {
                setFocused(false);
                setActive(-1);
              }}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(-1);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setQuery("");
                  input.current?.blur();
                }
                if (!expanded || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === "ArrowDown" ? active + 1 : (active < 0 ? 0 : active) - 1;
                setActive((next + options.length) % options.length);
              }}
            />
            <kbd className="command-hint">/</kbd>
            {expanded && (
              <ul id="options" className="command-options" role="listbox" aria-label="Suggestions">
                {options.map(({ code, label }, i) => (
                  <li
                    role="option"
                    key={code}
                    id={`option-${i}`}
                    aria-selected={active === i}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => open(code)}
                  >
                    <code>{code}</code>
                    <span>{label}</span>
                  </li>
                ))}
              </ul>
            )}
          </form>
          <div className="flex items-center gap-1">
            <button
              aria-label="Show shortcuts"
              className="icon-button"
              onClick={() => dialog.current?.showModal()}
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
        <h2 id="shortcuts-title">Keyboard shortcuts</h2>
        <ShortcutList />
        <button className="action" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </dialog>
    </>
  );
}
