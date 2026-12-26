export type Width = () => number;

export function pad(s: string, options?: Width): string {
  const width = options?.() ?? 4;
  return s.padStart(width, ".");
}
