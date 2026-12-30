import { LineSeries, LineStyle, type UTCTimestamp } from "lightweight-charts";
import { useCallback } from "react";
import type { components } from "../lib/api";
import { number, precision } from "../lib/format";
import { stamp } from "./Panel";
import { ChartCredit, type Plot, usePlot } from "./usePlot";
import styles from "./Comparison.module.css";

type Line = { symbol: string; history: components["schemas"]["MarketResponse_IndexedHistory_"] };

export default function ComparisonChart({ lines }: { lines: [Line, Line] }) {
  const dates = lines[0].history.data.points;
  const draw = useCallback(({ chart, token }: Plot) => {
    const times = dates.map(({ t }) => Date.parse(t) / 1000 as UTCTimestamp);
    const series = lines.map(({ history }, i) => {
      const line = chart.addSeries(LineSeries, {
        color: token(history.stale ? "ink-muted" : i ? "ink" : "sage-deep"),
        lineStyle: i ? LineStyle.Dashed : LineStyle.Solid,
        lineWidth: 2, priceLineVisible: false, lastValueVisible: false,
      });
      line.setData(history.data.points.map((point, n) => ({ time: times[n], value: point.index })));
      return line;
    });
    series[0].createPriceLine({
      price: 100, color: token("sage"), lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false,
    });
    return (i: number) => chart.setCrosshairPosition(dates[i].index, times[i], series[0]);
  }, [dates, lines]);
  const { plot, index } = usePlot(dates.length, draw);
  return <>
    <div className={styles.legend} role="group" aria-label="Indexed closes">
      <time dateTime={dates[index].t}>{stamp(dates[index].t)}</time>
      {lines.map(({ symbol, history }) => {
        const { close, index: level } = history.data.points[index];
        return <span key={symbol} data-stale={history.stale}>
          <code>{symbol}</code> <strong>{number(level)}</strong>
          <small>{number(close, false, precision(close))} {history.data.currency}{history.stale && " · Stale"}</small>
        </span>;
      })}
    </div>
    <div className={`plot ${styles.plot}`} ref={plot} tabIndex={0} role="group"
      aria-label="Indexed price chart" aria-describedby="comparison-basis" />
    <div className="plot-info" id="comparison-basis">
      <span>Index · 100 at the first common close on {stamp(dates[0].t)}. Common dates only.</span>
      <ChartCredit />
    </div>
  </>;
}
