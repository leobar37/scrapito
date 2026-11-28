/** Minimal fixed-width table for terminal output; no external dependency. */
export function renderTable(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, col) => Math.max(header.length, ...rows.map((row) => (row[col] ?? "").length)));
  const line = (cells: string[]): string => cells.map((cell, col) => cell.padEnd(widths[col] ?? 0)).join("  ");
  const separator = widths.map((w) => "-".repeat(w)).join("  ");
  return [line(headers), separator, ...rows.map(line)].join("\n");
}
