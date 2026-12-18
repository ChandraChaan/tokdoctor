import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Dataset } from './load.js';
import { fastMultiplier, type PriceBook } from './pricing.js';
import { CHARS_PER_TOKEN, IMAGE_TOKENS } from './sources/common.js';
import { contextSize, type Thread, type ToolEvent } from './types.js';

export interface Example {
  label: string;
  count: number;
  tokens: number;
  cost: number;
}

export interface Finding {
  id: string;
  title: string;
  what: string;
  fix: string;
  tokens: number;
  cost: number;
  /** Counted in the waste score. Info findings show what something costs without calling it waste. */
  counted: boolean;
  examples: Example[];
  /** What one example count means: times, replies, screenshots. */
  unit?: string;
  mobile?: boolean;
}

export interface WasteReport {
  findings: Finding[];
  wasteCost: number;
  totalCost: number;
  share: number;
  grade: string;
  startup?: { median: number; sessions: number };
  rulesFiles: Array<{ path: string; tokens: number }>;
}

/** Outputs bigger than this are worth trimming; we assume a trimmed one could fit in KEEP. */
export const BIG_OUTPUT = 5000;
const KEEP = 1500;
const LONG_CONTEXT = 150_000;

export const GENERATED: Array<{ label: string; re: RegExp }> = [
  { label: '*.g.dart / *.freezed.dart', re: /\.(g|freezed|mocks|gr|gen|pb|pbenum|pbjson|pbserver)\.dart$/ },
  { label: 'node_modules/', re: /(^|\/)node_modules\// },
  { label: 'build output (build/, dist/, out/)', re: /(^|\/)(build|dist|out|\.next|\.nuxt|\.output|target)\// },
  { label: '.dart_tool/', re: /(^|\/)\.dart_tool\// },
  { label: 'Pods/ / DerivedData/', re: /(^|\/)(Pods|DerivedData)\// },
  { label: '.gradle/', re: /(^|\/)\.gradle\// },
  { label: 'Python caches / venv', re: /(^|\/)(__pycache__|\.venv|venv|\.mypy_cache|\.pytest_cache)\// },
  { label: 'coverage/', re: /(^|\/)coverage\// },
  {
    label: 'lock files',
    re: /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|pubspec\.lock|Podfile\.lock|Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock|go\.sum|bun\.lockb?)$/,
  },
  { label: 'minified / source maps', re: /\.(min\.(js|css)|js\.map|css\.map)$/ },
];

export const generatedLabel = (path: string) => GENERATED.find((g) => g.re.test(path))?.label;

const READ_CMD = /(?:^|[;&|]\s*|\s)(?:cat|head|tail|less|more|bat)\s+([^;&|]+)/g;
export function pathsInCommand(cmd: string): string[] {
  const out: string[] = [];
  for (const m of cmd.matchAll(READ_CMD))
    for (const part of m[1].trim().split(/\s+/)) if (part && !part.startsWith('-') && !/^\d+$/.test(part)) out.push(part.replace(/^["']|["']$/g, ''));
  return out;
}

// Commands that may change files on disk, so a later re-read is legitimate.
const MUTATES =
  /\b(sed\s+-i|format|--fix|checkout|reset|apply|stash|build_runner|prettier|mv|cp|rm|patch|pull|merge|rebase|generate|codegen)\b|[^2&]>\s*\S/;

const MOBILE_CMD = /^(flutter|dart|\.\/gradlew|gradlew|gradle|xcodebuild|pod|fastlane|xcrun|adb|melos)\b/;
const TWO_WORD = new Set(['npm', 'npx', 'pnpm', 'yarn', 'bun', 'flutter', 'dart', 'git', 'docker', 'kubectl', 'cargo', 'go', 'pod', 'fastlane', 'melos', 'python', 'python3', 'pip', 'uv', 'gh', 'xcrun']);

/** "cd app && FOO=1 ./gradlew assembleDebug --info" -> "./gradlew assembleDebug" */
export function commandGroup(cmd: string): string {
  let s = cmd.trim().split('\n')[0];
  const parts = s.split(/\s*(?:&&|;|\|\|)\s*/).filter((p) => !/^(cd|export|source|set)\b/.test(p.trim()));
  s = (parts[0] ?? s).trim().replace(/^(\w+=\S*\s+)+/, '').replace(/^(time|sudo|env)\s+/, '');
  const words = s.split(/\s+/).filter((w) => !w.startsWith('-'));
  const first = words[0] ?? '';
  const base = first.includes('/') && !first.startsWith('./') ? basename(first) : first;
  if (/gradlew$/.test(base) || TWO_WORD.has(base)) return [base, words[1]].filter(Boolean).join(' ');
  if (base === 'xcodebuild') return words.includes('test') ? 'xcodebuild test' : 'xcodebuild';
  return base || '(empty command)';
}

export function toolLabel(tool: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (!m) return tool;
  let server = m[1];
  if (/^[0-9a-f-]{20,}$/.test(server)) server = 'mcp';
  else if (server.startsWith('plugin_')) server = server.split('_').at(-1) ?? server;
  return `${server}: ${m[2]}`;
}

const upper = (arr: number[], v: number) => {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

class ThreadCost {
  private ts: number[];
  constructor(
    private th: Thread,
    private prices: PriceBook,
  ) {
    this.ts = th.calls.map((c) => c.ts);
  }

  /**
   * What it cost to carry `tokens` of extra context from `at` until the session ended or
   * was compacted: written to the prompt cache once, then read back by every later request.
   */
  carry(at: number, tokens: number): number {
    if (tokens <= 0) return 0;
    const i = upper(this.ts, at);
    if (i >= this.ts.length) return 0;
    const stop = this.th.compactions.find((c) => c > at) ?? Infinity;
    const j = stop === Infinity ? this.ts.length : upper(this.ts, stop - 1);
    const later = j - i;
    if (later <= 0) return 0;
    const call = this.th.calls[i];
    const p = this.prices.lookup(call.model);
    if (!p) return 0;
    const write = call.usage.cacheWrite1h > call.usage.cacheWrite5m ? p.cacheWrite1h : p.cacheWrite5m;
    return ((tokens * (write + (later - 1) * p.cacheRead)) / 1e6) * (call.fast ? fastMultiplier(call.model) : 1);
  }
}

class Group {
  private map = new Map<string, Example>();
  add(label: string, tokens: number, cost: number) {
    const e = this.map.get(label) ?? { label, count: 0, tokens: 0, cost: 0 };
    e.count++;
    e.tokens += tokens;
    e.cost += cost;
    this.map.set(label, e);
  }
  get list() {
    return [...this.map.values()].sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
  }
  get tokens() {
    return this.list.reduce((s, e) => s + e.tokens, 0);
  }
  get cost() {
    return this.list.reduce((s, e) => s + e.cost, 0);
  }
}

export function gradeFor(share: number): string {
  if (share < 0.05) return 'A';
  if (share < 0.1) return 'B';
  if (share < 0.2) return 'C';
  if (share < 0.3) return 'D';
  return 'F';
}

export function findWaste(data: Dataset): WasteReport {
  const generated = new Group();
  const rereads = new Group();
  const big = new Group();
  const shots = new Group();
  const rebuilds = new Group();
  const resets = new Group();
  const long = new Group();
  let mobileBig = false;
  const bigCommand = new Set<string>();
  const startups: number[] = [];
  let totalCost = 0;

  for (const th of data.threads) {
    const tc = new ThreadCost(th, data.prices);
    const used = new Set<ToolEvent>();
    for (const call of th.calls) totalCost += call.cost ?? 0;

    // Generated and vendored files the agent read.
    for (const e of th.tools) {
      if (e.resultTokens < 200) continue;
      const paths = e.kind === 'read' && e.target ? [e.target] : e.kind === 'command' && e.target ? pathsInCommand(e.target) : [];
      const label = paths.map(generatedLabel).find(Boolean);
      if (!label) continue;
      used.add(e);
      generated.add(label, e.resultTokens, tc.carry(e.ts, e.resultTokens));
    }

    // The same file (and range) read again with nothing changed in between.
    const seen = new Map<string, Set<string>>(); // path -> readKeys
    let ci = 0;
    for (const e of th.tools) {
      while (ci < th.compactions.length && th.compactions[ci] <= e.ts) {
        seen.clear(); // after a compaction the agent really has forgotten the file
        ci++;
      }
      if (e.kind === 'write' && e.target) seen.delete(e.target);
      else if (e.kind === 'command' && e.target && MUTATES.test(e.target)) seen.clear();
      else if (e.kind === 'read' && e.target && e.readKey) {
        const keys = seen.get(e.target) ?? new Set<string>();
        if (keys.has(e.readKey) && e.resultTokens >= 300 && !used.has(e)) {
          used.add(e);
          rereads.add(basename(e.target), e.resultTokens, tc.carry(e.ts, e.resultTokens));
        }
        keys.add(e.readKey);
        seen.set(e.target, keys);
      }
    }

    // Huge outputs, and screenshots.
    for (const e of th.tools) {
      const imageTokens = e.images * IMAGE_TOKENS;
      if (imageTokens) shots.add(toolLabel(e.tool), imageTokens, tc.carry(e.ts, imageTokens));
      const text = e.resultTokens - imageTokens;
      if (used.has(e) || text < BIG_OUTPUT) continue;
      const label =
        e.kind === 'command' && e.target ? commandGroup(e.target) : e.kind === 'read' ? 'Read (large files)' : toolLabel(e.tool);
      if (e.kind === 'command') {
        bigCommand.add(label);
        if (MOBILE_CMD.test(label)) mobileBig = true;
      }
      const trimmable = text - KEEP;
      big.add(label, trimmable, tc.carry(e.ts, trimmable));
    }

    // Prompt cache thrown away and rebuilt.
    const uses1h = th.calls.some((c) => c.usage.cacheWrite1h > 0);
    // Anthropic-style logs count cache writes separately. Where a tool doesn't (OpenAI, Gemini,
    // most non-Claude tools), everything not read from cache was sent fresh.
    const writesLogged = th.source !== 'codex' && th.calls.some((c) => c.usage.cacheWrite5m + c.usage.cacheWrite1h > 0);
    const ttl = uses1h ? 3_600_000 : 300_000;
    let ci2 = 0;
    for (let i = 1; i < th.calls.length; i++) {
      const prev = th.calls[i - 1];
      const cur = th.calls[i];
      let compactedBetween = false;
      while (ci2 < th.compactions.length && th.compactions[ci2] <= cur.ts) {
        if (th.compactions[ci2] > prev.ts) compactedBetween = true;
        ci2++;
      }
      if (compactedBetween) continue;
      const prevCtx = contextSize(prev.usage);
      const fresh = cur.usage.cacheWrite5m + cur.usage.cacheWrite1h + (writesLogged ? 0 : cur.usage.input);
      if (prevCtx < 20_000 || fresh < 15_000 || fresh < 0.6 * prevCtx) continue;
      const p = data.prices.lookup(cur.model);
      if (!p) continue;
      const write = cur.usage.cacheWrite1h > cur.usage.cacheWrite5m ? p.cacheWrite1h : p.cacheWrite5m;
      const extra = ((fresh * (write - p.cacheRead)) / 1e6) * (cur.fast ? fastMultiplier(cur.model) : 1);
      const gap = cur.ts - prev.ts;
      if (prev.model !== cur.model) rebuilds.add('after switching model', fresh, extra);
      else if (gap > ttl) rebuilds.add(`after a break over ${uses1h ? '1 hour' : '5 minutes'}`, fresh, extra);
      else resets.add('no break (tools, settings or system prompt changed)', fresh, extra);
    }

    // Very long conversations: every reply re-reads everything.
    for (const call of th.calls) {
      const ctx = contextSize(call.usage);
      if (ctx > LONG_CONTEXT && call.cost) long.add(th.project, ctx - LONG_CONTEXT, (call.cost * (ctx - LONG_CONTEXT)) / ctx);
    }

    if (!th.sidechain && th.calls.length) startups.push(contextSize(th.calls[0].usage));
  }

  const findings: Finding[] = [];
  const push = (f: Omit<Finding, 'tokens' | 'cost' | 'examples'>, g: Group) => {
    if (!g.list.length) return;
    findings.push({ ...f, tokens: g.tokens, cost: g.cost, examples: g.list });
  };

  const bigKinds = new Set(big.list.map((e) => (e.label === 'Read (large files)' ? 'read' : bigCommand.has(e.label) ? 'command' : 'tool')));
  const bigFix: string[] = [];
  if (bigKinds.has('command'))
    bigFix.push(
      `Run noisy commands through \`npx tokdoctor run -- <command>\`: it keeps errors and the summary and drops the noise${mobileBig ? ' (Flutter, Gradle and Xcode logs shrink the most)' : ''}. Add that line to your agent's instructions file (CLAUDE.md, AGENTS.md, GEMINI.md…) so it does this on its own.`,
    );
  if (bigKinds.has('read')) bigFix.push('For big files, have the agent search first and read only the lines it needs.');
  if (bigKinds.has('tool')) bigFix.push('For MCP and browser tools, ask for filtered or paged results instead of full dumps.');
  push(
    {
      id: 'big-outputs',
      title: 'Huge tool outputs',
      what: `Outputs over ${BIG_OUTPUT / 1000}k tokens. Most of it is noise the agent didn't need, and it stays in the context for every reply after it.`,
      fix: bigFix.join(' '),
      counted: true,
      mobile: mobileBig,
    },
    big,
  );
  push(
    {
      id: 'cache-rebuilds',
      title: 'Prompt cache rebuilt',
      what: 'The whole conversation was sent again at full price because the cache had expired or the model changed.',
      fix: 'The cache lives 5 minutes (1 hour on some setups). After a long break, start a new session for a new task instead of resuming the old one, or /compact before you step away. Avoid switching models mid-session.',
      counted: true,
    },
    rebuilds,
  );
  push(
    {
      id: 'generated-files',
      title: 'Generated and vendored files read',
      what: 'The agent read files nobody should edit by hand: generated code, lock files, build output, dependencies.',
      fix: 'Run `npx tokdoctor fix` inside the project. It blocks these paths for the agent: Claude Code read rules, plus the ignore file of any other agent set up there (Cursor, Gemini CLI, Cline, Roo, Kilo).',
      counted: true,
    },
    generated,
  );
  push(
    {
      id: 'rereads',
      title: 'Same file read again, unchanged',
      what: 'A file (same lines) was read again with no edit in between, so the same text sits in the context twice.',
      fix: 'Usually a sign the session is too long. Keep one task per session, and ask the agent to search for the part it needs instead of re-reading whole files.',
      counted: true,
    },
    rereads,
  );
  push(
    {
      id: 'cache-resets',
      title: 'Cache reset without a break',
      what: 'The cache was rebuilt mid-session with no long pause. Usually tools were added or removed, or settings changed.',
      fix: 'Connect the MCP servers and tools you need before starting, not in the middle of a session.',
      counted: false,
    },
    resets,
  );
  push(
    {
      id: 'screenshots',
      title: 'Screenshots',
      what: 'Each screenshot costs about 1.5k tokens and stays in the context afterwards.',
      fix: 'Ask the agent to read the page text or accessibility tree first, and take screenshots only to check layout.',
      counted: false,
      unit: 'screenshots',
    },
    shots,
  );
  push(
    {
      id: 'long-sessions',
      title: `Conversations past ${LONG_CONTEXT / 1000}k tokens`,
      what: 'Every reply re-reads the whole conversation. Spend shown is the part above that size.',
      fix: 'Use /clear (or a new session) between unrelated tasks.',
      counted: false,
      unit: 'replies',
    },
    long,
  );

  findings.sort((a, b) => Number(b.counted) - Number(a.counted) || b.cost - a.cost);
  const wasteCost = findings.filter((f) => f.counted).reduce((s, f) => s + f.cost, 0);
  const share = totalCost ? wasteCost / totalCost : 0;
  startups.sort((a, b) => a - b);

  return {
    findings,
    wasteCost,
    totalCost,
    share,
    grade: gradeFor(share),
    startup: startups.length ? { median: startups[Math.floor(startups.length / 2)], sessions: startups.length } : undefined,
    rulesFiles: rulesFiles(data),
  };
}

/** Instruction files the agents load into every session, per project and per user. */
export const PROJECT_RULES_FILES = [
  'CLAUDE.md',
  'CLAUDE.local.md',
  join('.claude', 'CLAUDE.md'),
  'AGENTS.md',
  'GEMINI.md',
  'QWEN.md',
  join('.github', 'copilot-instructions.md'),
  '.clinerules',
  '.cursorrules',
];
const GLOBAL_RULES_FILES = [
  join('.claude', 'CLAUDE.md'),
  join('.codex', 'AGENTS.md'),
  join('.gemini', 'GEMINI.md'),
  join('.qwen', 'QWEN.md'),
  join('.copilot', 'copilot-instructions.md'),
  join('.config', 'opencode', 'AGENTS.md'),
];

/** Instruction files that load into every session, with rough sizes. */
function rulesFiles(data: Dataset): Array<{ path: string; tokens: number }> {
  const spend = new Map<string, number>();
  for (const t of data.threads) if (t.cwd) spend.set(t.cwd, (spend.get(t.cwd) ?? 0) + t.calls.reduce((s, c) => s + (c.cost ?? 0), 0));
  const cwds = [...spend.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([cwd]) => cwd);
  const candidates = GLOBAL_RULES_FILES.map((f) => join(homedir(), f));
  for (const cwd of cwds) for (const f of PROJECT_RULES_FILES) candidates.push(join(cwd, f));
  const out: Array<{ path: string; tokens: number }> = [];
  for (const path of new Set(candidates)) {
    if (!existsSync(path)) continue;
    try {
      out.push({ path, tokens: Math.ceil(readFileSync(path, 'utf8').length / CHARS_PER_TOKEN) });
    } catch {}
  }
  return out.sort((a, b) => b.tokens - a.tokens);
}
