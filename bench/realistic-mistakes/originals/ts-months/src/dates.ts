const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function daysInMonth(year: number, month: number): number {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return month === 1 && leap ? 29 : DAYS[month];
}

/** The same day some months later, or the last day of that month when it is shorter. */
export function addMonths(date: string, months: number): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (parts === null) throw new RangeError(`not a date: ${date}`);
  const year = Number(parts[1]);
  const month = Number(parts[2]) - 1;
  const day = Number(parts[3]);
  if (month < 0 || month > 11 || day < 1 || day > daysInMonth(year, month)) throw new RangeError(`not a date: ${date}`);
  if (!Number.isInteger(months)) throw new RangeError("months must be a whole number");
  const index = year * 12 + month + months;
  if (index < 0 || index >= 120000) throw new RangeError("the new date is out of range");
  const newYear = Math.floor(index / 12);
  const newMonth = index % 12;
  const newDay = Math.min(day, daysInMonth(newYear, newMonth));
  return [String(newYear).padStart(4, "0"), String(newMonth + 1).padStart(2, "0"), String(newDay).padStart(2, "0")].join("-");
}
