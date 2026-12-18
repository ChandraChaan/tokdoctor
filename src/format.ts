const colorOn =
  process.stdout.isTTY === true &&
  !process.env.NO_COLOR &&
  process.env.TERM !== 'dumb' &&
  !process.argv.includes('--no-color');

const paint = (open: number, close: number) => (s: string | number) =>
  colorOn ? `\x1b[${open}m${s}\x1b[${close}m` : String(s);

export const c = {
  bold: paint(1, 22),
  dim: paint(2, 22),
  red: paint(31, 39),
  green: paint(32, 39),
  yellow: paint(33, 39),
  blue: paint(34, 39),
  magenta: paint(35, 39),
  cyan: paint(36, 39),
  gray: paint(90, 39),
};

const ANSI = /\x1b\[[0-9;]*m/g;
export const visibleLength = (s: string) => s.replace(ANSI, '').length;

export function padEnd(s: string, width: number): string {
  return s + ' '.repeat(Math.max(0, width - visibleLength(s)));
}

export function padStart(s: string, width: number): string {
  return ' '.repeat(Math.max(0, width - visibleLength(s))) + s;
}

const trimNum = (n: number, digits: number) => String(parseFloat(n.toFixed(digits)));

export function tokens(n: number): string {
  if (n >= 1e9) return trimNum(n / 1e9, 2) + 'B';
  if (n >= 1e6) return trimNum(n / 1e6, n >= 1e8 ? 0 : 1) + 'M';
  if (n >= 1e3) return trimNum(n / 1e3, n >= 1e5 ? 0 : 1) + 'k';
  return String(Math.round(n));
}

export function usd(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return '—';
  if (n === 0) return '$0';
  if (n < 0.01) return '<$0.01';
  if (n >= 1000) return '$' + Math.round(n).toLocaleString('en-US');
  if (n >= 100) return '$' + Math.round(n);
  return '$' + n.toFixed(2);
}

export const int = (n: number) => Math.round(n).toLocaleString('en-US');

export function pct(part: number, whole: number): string {
  if (!whole) return '0%';
  const p = (part / whole) * 100;
  if (p > 0 && p < 1) return '<1%';
  return Math.round(p) + '%';
}

export function bar(value: number, max: number, width = 20): string {
  const filled = max > 0 ? Math.max(value > 0 ? 1 : 0, Math.round((value / max) * width)) : 0;
  return c.cyan('█'.repeat(filled)) + c.gray('░'.repeat(width - filled));
}

/** Simple aligned table. align: 'l' or 'r' per column. */
export function table(rows: string[][], align: string, gap = 2): string {
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, visibleLength(cell))));
  return rows
    .map((row) =>
      row
        .map((cell, i) => (align[i] === 'r' ? padStart(cell, widths[i]) : padEnd(cell, widths[i])))
        .join(' '.repeat(gap))
        .trimEnd(),
    )
    .join('\n');
}

export function shorten(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + '…';
}

export function localDay(ts: number): string {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export function prettyDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** claude-opus-5-5 -> Opus 5.5, claude-sonnet-4-5-20250929 -> Sonnet 4.5 */
export function modelName(id: string): string {
  const m = /^claude-(?:(\d)-(\d)-)?([a-z]+)(?:-(\d{1,2})(?!\d))?(?:-(\d)(?!\d))?/.exec(id);
  if (!m) return id;
  const [, oldMajor, oldMinor, family, major, minor] = m;
  const fam = family[0].toUpperCase() + family.slice(1);
  if (oldMajor) return `${fam} ${oldMajor}.${oldMinor}`;
  if (!major) return fam;
  return minor ? `${fam} ${major}.${minor}` : `${fam} ${major}`;
}

export function heading(s: string): string {
  return c.bold(s);
}
