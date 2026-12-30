import { ColorType, createChart, LineStyle, type IChartApi } from "lightweight-charts";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

function watchTheme(change: () => void) {
  const observer = new MutationObserver(change);
  observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

export type Plot = { chart: IChartApi; token: (name: string) => string; fontFamily: string };

export function usePlot(count: number, draw: (plot: Plot) => (index: number) => void, intraday = false) {
  const plot = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const last = count - 1;
  const index = cursor !== null && cursor <= last ? cursor : last;
  const currentIndex = useEffectEvent(() => index);
  const theme = useSyncExternalStore(watchTheme, () => document.documentElement.dataset.theme, () => "light");

  useEffect(() => {
    const host = plot.current!;
    const style = getComputedStyle(host);
    const token = (name: string) => style.getPropertyValue(`--${name}`).trim();
    const grid = token("line");
    const crosshair = { color: token("sage"), labelBackgroundColor: token("sage-deep") };
    const chart = createChart(host, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: token("paper-raised") },
        textColor: token("ink-muted"), fontFamily: style.fontFamily, fontSize: 12,
        panes: { separatorColor: grid, enableResize: false },
        attributionLogo: false,
      },
      grid: { vertLines: { visible: false }, horzLines: { color: grid, style: LineStyle.Dotted } },
      crosshair: { vertLine: crosshair, horzLine: crosshair },
      rightPriceScale: { borderColor: grid, entireTextOnly: true },
      timeScale: { borderColor: grid, timeVisible: intraday, secondsVisible: false,
        minBarSpacing: 0.001, fixLeftEdge: true, fixRightEdge: true, lockVisibleTimeRangeOnResize: true },
      handleScroll: { vertTouchDrag: false },
    });
    const move = draw({ chart, token, fontFamily: style.fontFamily });
    const scale = chart.timeScale();
    scale.fitContent();
    let active = currentIndex();
    const restore = requestAnimationFrame(() => {
      if (active !== last) move(active);
    });
    function inspect(i: number) {
      active = i;
      setCursor(i === last ? null : i);
      const range = scale.getVisibleLogicalRange();
      if (range && (i < range.from || i > range.to)) {
        const width = range.to - range.from;
        const from = Math.max(0, Math.min(last - width, i - width / 2));
        scale.setVisibleLogicalRange({ from, to: from + width });
      }
      move(i);
    }
    // Focusing the chart can scroll it under a stationary mouse.
    let followingPointer = false;
    function follow() { followingPointer = true; }
    chart.subscribeCrosshairMove(({ logical }) => {
      if (!followingPointer) return;
      active = logical !== undefined && logical >= 0 && logical <= last ? logical : last;
      setCursor(active === last ? null : active);
    });
    chart.subscribeClick(({ logical }) => {
      if (logical !== undefined && logical >= 0 && logical <= last) inspect(logical);
    });
    function onKey(event: KeyboardEvent) {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const target = { ArrowLeft: active - 1, ArrowRight: active + 1, Home: 0, End: last }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      followingPointer = false;
      inspect(Math.max(0, Math.min(target, last)));
    }
    host.addEventListener("pointermove", follow, true);
    host.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(restore);
      host.removeEventListener("pointermove", follow, true);
      host.removeEventListener("keydown", onKey);
      chart.remove();
    };
  }, [draw, intraday, last, theme]);
  return { plot, index };
}

export function ChartCredit() {
  return <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">
    TradingView Lightweight Charts™ · © 2025 TradingView, Inc.
  </a>;
}
