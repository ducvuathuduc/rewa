/**
 * A table as CSV text, with a first line of column names. A missing or null field is empty.
 *
 * @param {Record<string, string | null>[]} rows
 * @param {string[]} columns
 * @returns {string}
 */
export function toCsv(rows, columns) {
  const cell = value => {
    if (value === null || value === undefined) return "";
    return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  };
  const lines = [columns.map(cell).join(",")];
  for (const row of rows) {
    lines.push(columns.map(column => cell(Object.hasOwn(row, column) ? row[column] : null)).join(","));
  }
  return lines.join("\n");
}
