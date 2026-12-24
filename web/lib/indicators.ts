// Warm-up points stay null so each line shares the candles' time index.
type Line = (number | null)[];

export function sma(values: number[], period: number): Line {
  let total = 0;
  return values.map((value, i) => {
    total += value;
    if (i >= period) total -= values[i - period];
    return i + 1 < period ? null : total / period;
  });
}

export function ema(values: number[], period: number): Line {
  const alpha = 2 / (period + 1);
  let mean = 0;
  return values.map((value, i) => {
    if (i < period) mean += value / period;
    else mean += alpha * (value - mean);
    return i + 1 < period ? null : mean;
  });
}

export function rsi(values: number[], period: number): Line {
  let gain = 0;
  let loss = 0;
  return values.map((value, i) => {
    if (i === 0) return null;
    const change = value - values[i - 1];
    // Wilder: simple averages over the first period, then weight each new move by 1/n.
    const weight = i <= period ? 1 : (period - 1) / period;
    gain = gain * weight + Math.max(0, change) / period;
    loss = loss * weight + Math.max(0, -change) / period;
    if (i < period) return null;
    return gain + loss === 0 ? 50 : (100 * gain) / (gain + loss);
  });
}

export function macd(values: number[]) {
  const fast = ema(values, 12);
  const line = ema(values, 26).map((slow, i) => (slow === null ? null : fast[i]! - slow));
  const valid = line.filter((point) => point !== null);
  const signal: Line = [...Array(line.length - valid.length).fill(null), ...ema(valid, 9)];
  const histogram = signal.map((value, i) => (value === null ? null : line[i]! - value));
  return { macd: line, signal, histogram };
}
