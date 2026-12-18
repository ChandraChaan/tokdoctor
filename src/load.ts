import { PriceBook } from './pricing.js';
import { claudeFiles, readClaudeFile } from './sources/claude.js';
import { codexFiles, readCodexFile } from './sources/codex.js';
import { newContext, type ParseContext } from './sources/common.js';
import type { Range, Source, Thread } from './types.js';

export interface LoadOptions {
  range: Range;
  sources?: Source[];
  project?: string;
  offline?: boolean;
  quiet?: boolean;
}

export interface Dataset {
  threads: Thread[];
  prices: PriceBook;
  range: Range;
  files: number;
}

interface Reader {
  source: Source;
  files: (sinceMs: number) => Promise<string[]>;
  read: (file: string, ctx: ParseContext) => Promise<Thread>;
}

// To support a new tool, add a reader here. See CONTRIBUTING.md.
const READERS: Reader[] = [
  { source: 'claude', files: claudeFiles, read: readClaudeFile },
  { source: 'codex', files: codexFiles, read: readCodexFile },
];

const progress = (msg: string, quiet?: boolean) => {
  if (quiet || !process.stderr.isTTY) return;
  process.stderr.write(`\r\x1b[2K${msg}`);
};

export async function load(opts: LoadOptions): Promise<Dataset> {
  const { range } = opts;
  // A file last touched before the range can't contain anything in it.
  const sinceMs = range.since - 60_000;
  const jobs: Array<{ reader: Reader; file: string }> = [];
  for (const reader of READERS) {
    if (opts.sources && !opts.sources.includes(reader.source)) continue;
    for (const file of await reader.files(sinceMs)) jobs.push({ reader, file });
  }

  const ctx = newContext();
  const threads: Thread[] = [];
  let done = 0;
  // Sequential on purpose: dedupe needs a stable order, and disk is the bottleneck anyway.
  jobs.sort((a, b) => a.file.localeCompare(b.file));
  for (const job of jobs) {
    progress(`Reading logs… ${++done}/${jobs.length}`, opts.quiet);
    try {
      const t = await job.reader.read(job.file, ctx);
      if (opts.project && t.project.toLowerCase() !== opts.project.toLowerCase()) continue;
      t.calls = t.calls.filter((c) => c.ts >= range.since && c.ts <= range.until).sort((a, b) => a.ts - b.ts);
      t.tools = t.tools.filter((e) => e.ts >= range.since && e.ts <= range.until).sort((a, b) => a.ts - b.ts);
      t.compactions.sort((a, b) => a - b);
      if (t.calls.length) threads.push(t);
    } catch {
      // A half-written or unreadable file shouldn't stop the report.
    }
  }
  progress('', opts.quiet);

  const prices = new PriceBook();
  const needsOnline = threads.some((t) => t.calls.some((c) => !c.model.startsWith('claude-')));
  if (needsOnline && !opts.offline) await prices.loadOnline();
  for (const t of threads) for (const c of t.calls) c.cost = prices.cost(c);

  return { threads, prices, range, files: jobs.length };
}
