const UNITS = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };

/**
 * Milliseconds of a duration: "1h30m" gives 5400000.
 *
 * @param {string} text
 * @returns {number}
 */
export function parseDuration(text) {
  const input = text.trim();
  if (input === "") throw new SyntaxError("empty duration");
  if (!/^(?:[0-9]+(?:ms|s|m|h|d))+$/.test(input)) throw new SyntaxError(`bad duration: ${input}`);
  let total = 0;
  for (const [, count, unit] of input.matchAll(/([0-9]+)(ms|s|m|h|d)/g)) {
    total += Number(count) * UNITS[unit];
  }
  return total;
}
