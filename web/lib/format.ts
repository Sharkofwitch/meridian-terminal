export function number(value: number, signed = false, decimals = 2) {
  return value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    signDisplay: signed ? "exceptZero" : "auto",
  });
}

export function precision(price: number) {
  return price >= 1 ? 2 : Math.min(8, 3 - Math.floor(Math.log10(price)));
}
