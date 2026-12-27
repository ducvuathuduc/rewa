import { round } from "../money/round.js";

export const total = (values: number[]): number => round(values.reduce((sum, value) => sum + value, 0));
export const label = (amount: number): string => `Total: ${round(amount)}`;
export const each = (values: number[], show: (value: number) => void): void => values.map(round).forEach(show);
