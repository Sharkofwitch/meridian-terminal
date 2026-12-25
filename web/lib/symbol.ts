export const symbolPattern = /^\^?[A-Z0-9][A-Z0-9.-]{0,18}(?:=[A-Z])?$/;

export function normalizeSymbol(input: string): string | null {
  const symbol = input.trim().toUpperCase();
  return symbolPattern.test(symbol) ? symbol : null;
}
