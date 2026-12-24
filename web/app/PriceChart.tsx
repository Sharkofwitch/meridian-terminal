import {
  CandlestickSeries, ColorType, createChart, createTextWatermark, HistogramSeries, LineSeries, LineStyle,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { components } from "../lib/api";
import { number, precision } from "../lib/format";
import { ema, macd, rsi, sma } from "../lib/indicators";
import { stamp } from "./Panel";
import type { Indicator } from "./Security";

type History = components["schemas"]["History"];
type Props = { series: History; selected: Indicator[] };

function watchTheme(change: () => void) {
  const observer = new MutationObserver(change);
  observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

function studies({ bars, priorCloses = [] }: History, selected: Indicator[]) {
  const closes = priorCloses.concat(bars.map((bar) => bar.c));
  const visible = (values: (number | null)[]) => values.slice(priorCloses.length);
  const lines = new Map<string, (number | null)[]>();
  if (selected.includes("SMA 50")) lines.set("SMA 50", visible(sma(closes, 50)));
  if (selected.includes("SMA 200")) lines.set("SMA 200", visible(sma(closes, 200)));
  if (selected.includes("EMA 20")) lines.set("EMA 20", visible(ema(closes, 20)));
  if (selected.includes("RSI 14")) lines.set("RSI 14", visible(rsi(closes, 14)));
  if (selected.includes("MACD")) {
    const result = macd(closes);
    lines.set("MACD", visible(result.macd));
    lines.set("Signal", visible(result.signal));
    lines.set("Histogram", visible(result.histogram));
  }
  return lines;
}

export default function PriceChart({ series, selected }: Props) {
  const { bars, interval, currency } = series;
  const plot = useRef<HTMLDivElement>(null);
  const followingPointer = useRef(false);
  const [cursor, setCursor] = useState<number | null>(null);
  const last = bars.length - 1;
  const index = cursor !== null && bars[cursor] ? cursor : last;
  const currentIndex = useEffectEvent(() => index);
  const bar = bars[index];
  const digits = precision(bars[last].c);
  const lines = useMemo(() => studies(series, selected), [series, selected]);
  const theme = useSyncExternalStore(watchTheme, () => document.documentElement.dataset.theme, () => "light");
  const intraday = interval === "5m";
  const hasVolume = bars.some((b) => b.v !== null);
  const extraPanes = Number(lines.has("RSI 14")) + Number(lines.has("MACD"));

  useEffect(() => {
    const host = plot.current!;
    const style = getComputedStyle(host);
    const token = (name: string) => style.getPropertyValue(`--${name}`).trim();
    const up = token("up"), down = token("down"), grid = token("line"), accent = token("sage-deep");
    const crosshair = { color: token("sage"), labelBackgroundColor: accent };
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
    const times = bars.map(({ t }) => (Date.parse(t) / 1000) as UTCTimestamp);
    const priceFormat = { type: "price" as const, precision: digits, minMove: 10 ** -digits };
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: up, downColor: down, wickUpColor: up, wickDownColor: down,
      borderVisible: false, priceLineVisible: false, priceFormat,
    });
    candles.setData(bars.map(({ o, h, l, c }, i) => ({
      time: times[i], open: o, high: h, low: l, close: c,
    })));
    const panes = [currency];
    if (hasVolume) {
      const volume = chart.addSeries(HistogramSeries, {
        priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false,
      }, panes.length);
      volume.priceScale().applyOptions({ scaleMargins: { top: 0.25, bottom: 0.16 }, tickMarkDensity: 1.8 });
      volume.setData(bars.flatMap(({ o, c, v }, i) => v === null ? [] :
        [{ time: times[i], value: v, color: (c >= o ? up : down) + "99" }]));
      panes.push("Volume");
    }
    for (const [label, values] of lines) {
      if (label === "RSI 14" || label === "MACD") panes.push(label);
      const pane = label.startsWith("SMA") || label === "EMA 20" ? 0 : panes.length - 1;
      const data = values.flatMap((v, i) => v === null ? [] : [{ time: times[i], value: v }]);
      if (label === "Histogram") {
        chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, pane)
          .setData(data.map((p) => ({ ...p, color: (p.value >= 0 ? up : down) + "80" })));
      } else {
        const dashed = label === "SMA 200" || label === "Signal";
        const line = chart.addSeries(LineSeries, {
          color: dashed ? token("ink") : label === "EMA 20" ? token("ink-muted") : accent,
          lineStyle: dashed ? LineStyle.Dashed : label === "EMA 20" ? LineStyle.Dotted : LineStyle.Solid,
          lineWidth: 2, priceLineVisible: false, lastValueVisible: false, priceFormat,
        }, pane);
        line.setData(data);
      }
    }
    chart.panes().forEach((pane, i) => {
      pane.setStretchFactor(i === 0 ? 4 : 1);
      createTextWatermark(pane, {
        horzAlign: "left", vertAlign: "top",
        lines: [{ text: panes[i], color: token("ink-muted"), fontSize: 12, fontFamily: style.fontFamily }],
      });
    });
    const scale = chart.timeScale();
    scale.fitContent();
    let active = currentIndex();
    const restore = requestAnimationFrame(() => {
      if (active !== last) chart.setCrosshairPosition(bars[active].c, times[active], candles);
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
      chart.setCrosshairPosition(bars[i].c, times[i], candles);
    }
    chart.subscribeCrosshairMove(({ logical }) => {
      // Focusing the chart can scroll it under a stationary mouse.
      if (!followingPointer.current) return;
      active = logical !== undefined && bars[logical] ? logical : last;
      setCursor(active === last ? null : active);
    });
    chart.subscribeClick(({ logical }) => {
      if (logical !== undefined && bars[logical]) inspect(logical);
    });
    function onKey(event: KeyboardEvent) {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const target = { ArrowLeft: active - 1, ArrowRight: active + 1, Home: 0, End: last }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      followingPointer.current = false;
      inspect(Math.max(0, Math.min(target, last)));
    }
    host.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(restore);
      host.removeEventListener("keydown", onKey);
      chart.remove();
    };
  }, [bars, digits, hasVolume, intraday, last, lines, theme, currency]);

  return (
    <>
      <div className="candle" aria-label="Candle details" role="group">
        <time dateTime={bar.t}>{stamp(bar.t)}</time>
        {(["o", "h", "l", "c"] as const).map((field) => (
          <span key={field}><b>{field.toUpperCase()}</b> {number(bar[field], false, precision(bar.c))}</span>
        ))}
        <span><b>Vol</b> {bar.v?.toLocaleString("en-US") ?? "Unavailable"}</span>
      </div>
      {lines.size > 0 && (
        <div className="study-values">
          {[...lines].map(([label, values]) => (
            <span key={label} data-study={label}>
              <b>{label}</b> {values[index] === null ? "Insufficient history" : number(values[index])}
            </span>
          ))}
        </div>
      )}
      <div className="plot" data-extra={extraPanes} ref={plot} tabIndex={0} role="group"
        onPointerMoveCapture={() => { followingPointer.current = true; }}
        aria-label="Price chart" aria-describedby="plot-info" />
      <div className="plot-info" id="plot-info">
        <span>
          {currency} · {intraday ? "5 min bars · UTC" : `Daily · ${series.adjustment}`} ·{" "}
          {hasVolume ? "Volume in units" : "Volume unavailable"}
        </span>
        <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">
          TradingView Lightweight Charts™ · © 2025 TradingView, Inc.
        </a>
      </div>
      {series.omitted > 0 && <p className="chart-note">{series.omitted} invalid bars omitted from source history.</p>}
    </>
  );
}
