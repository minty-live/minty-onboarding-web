/** A row as the account form needs it: its code and type. */
export type CodedRow = { code: string; type: string };

/** A block's catch-all code (6998 Cash over/shortage, 6999 Other Expense): it sits at the end on
 * purpose, so it never sets the next code - minty_shared.accounts.next_code's rule. */
const catchAll = (n: number) => n % 1000 >= 998;

/**
 * The next free code per type, as the screen stands. The server's `next_code` counts only the
 * saved accounts; step 4 holds an added, edited or ticked row until Save & Next, so a second add
 * offered the same code again (the user, 2026-12-21: 6901, then 6901). Each type's code is the
 * server's, raised past the highest held row of that type, then past any code a row on the screen
 * already has.
 */
export function nextCodes(
  server: Record<string, string>,
  rows: CodedRow[],
): Record<string, string> {
  const taken = new Set(rows.map((r) => r.code.trim()).filter(Boolean));
  const out: Record<string, string> = {};
  for (const [type, code] of Object.entries(server)) {
    if (!/^\d+$/.test(code)) {
      out[type] = code;
      continue;
    }
    const width = code.length;
    const mine = rows
      .filter((r) => r.type === type && /^\d+$/.test(r.code.trim()))
      .map((r) => Number(r.code.trim()))
      .filter((n) => !catchAll(n));
    let n = Math.max(Number(code), mine.length ? Math.max(...mine) + 1 : 0);
    while (taken.has(String(n).padStart(width, "0")) || taken.has(String(n))) n += 1;
    out[type] = String(n).padStart(width, "0");
  }
  return out;
}
