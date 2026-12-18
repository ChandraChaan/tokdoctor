import { createReadStream, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import * as zlib from 'node:zlib';
import type { Thread, Usage } from '../types.js';
import { describeTool, findFiles, measure, projectName, tokensFor, type ParseContext, type ToolInfo } from './common.js';

/**
 * Codex CLI writes one rollout file per session:
 *   $CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl   (or .jsonl.zst)
 *   $CODEX_HOME/archived_sessions/rollout-…
 * Each line is {"timestamp", "type", "payload"}.
 */
export function codexDirs(): string[] {
  const homes = (process.env.CODEX_HOME || join(homedir(), '.codex'))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return homes.flatMap((h) => [join(h, 'sessions'), join(h, 'archived_sessions')]).filter((d) => existsSync(d));
}

const zstd = (zlib as unknown as { createZstdDecompress?: () => NodeJS.ReadWriteStream }).createZstdDecompress;

export async function codexFiles(sinceMs: number): Promise<string[]> {
  const files: string[] = [];
  const want = (n: string) => n.startsWith('rollout-') && (n.endsWith('.jsonl') || (n.endsWith('.jsonl.zst') && !!zstd));
  for (const dir of codexDirs()) files.push(...(await findFiles(dir, want, sinceMs)));
  // The same session can exist plain and compressed, live and archived. First one wins.
  const seen = new Set<string>();
  const out: string[] = [];
  const rank = (f: string) => (f.includes('archived_sessions') ? 2 : 0) + (f.endsWith('.zst') ? 1 : 0);
  for (const f of files.sort((a, b) => rank(a) - rank(b))) {
    const id = f.split(/[\\/]/).pop()!.replace(/\.zst$/, '');
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(f);
  }
  return out;
}

interface CodexTokens {
  input_tokens?: number;
  cached_input_tokens?: number;
  cache_write_input_tokens?: number;
  output_tokens?: number;
  reasoning_output_tokens?: number;
}

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function minus(a: CodexTokens, b: CodexTokens | undefined): CodexTokens {
  if (!b) return a;
  return {
    input_tokens: Math.max(0, n(a.input_tokens) - n(b.input_tokens)),
    cached_input_tokens: Math.max(0, n(a.cached_input_tokens) - n(b.cached_input_tokens)),
    cache_write_input_tokens: Math.max(0, n(a.cache_write_input_tokens) - n(b.cache_write_input_tokens)),
    output_tokens: Math.max(0, n(a.output_tokens) - n(b.output_tokens)),
  };
}

/** OpenAI counts cached tokens inside input_tokens, and reasoning inside output_tokens. */
function toUsage(t: CodexTokens): Usage {
  const cached = n(t.cached_input_tokens);
  const written = n(t.cache_write_input_tokens);
  return {
    input: Math.max(0, n(t.input_tokens) - cached - written),
    cacheRead: cached,
    cacheWrite5m: written,
    cacheWrite1h: 0,
    output: n(t.output_tokens),
  };
}

function parseArgs(raw: unknown): Record<string, unknown> | undefined {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw !== 'string') return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return { input: raw }; // freeform tools like apply_patch send raw text
  }
}

/** Current Codex prefixes command output with a small header; older versions wrapped it in JSON. */
function commandOutput(out: unknown): unknown {
  if (typeof out !== 'string') return out;
  if (out.startsWith('{')) {
    try {
      const parsed = JSON.parse(out);
      if (typeof parsed?.output === 'string') return parsed.output;
    } catch {}
  }
  const marker = out.indexOf('\nOutput:\n');
  return marker >= 0 && marker < 400 ? out.slice(marker + 9) : out;
}

function open(file: string): Readable {
  const raw = createReadStream(file);
  if (file.endsWith('.zst') && zstd) return raw.pipe(zstd()) as unknown as Readable;
  return raw;
}

export async function readCodexFile(file: string, ctx: ParseContext): Promise<Thread> {
  const thread: Thread = {
    key: file,
    source: 'codex',
    sessionId: '',
    cwd: '',
    project: '',
    sidechain: false,
    calls: [],
    tools: [],
    compactions: [],
  };
  const pending = new Map<string, ToolInfo>();
  let model = '';
  let fast = false;
  let lastTotal: CodexTokens | undefined;
  let lastTotalKey = '';
  const compactionIds = new Set<string>();
  const usageRecords: Array<{ ts: number; id: string; model?: string; usage: CodexTokens }> = [];

  const rl = createInterface({ input: open(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    let d: any;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = Date.parse(d.timestamp);
    const p = d.payload ?? {};

    switch (d.type) {
      case 'session_meta':
        thread.sessionId ||= p.id ?? p.session_id ?? '';
        thread.cwd ||= p.cwd ?? '';
        break;
      case 'turn_context':
        if (typeof p.model === 'string') model = p.model;
        thread.cwd ||= p.cwd ?? '';
        break;
      case 'compacted':
        if (!Number.isNaN(ts)) thread.compactions.push(ts);
        if (typeof p.compaction_response_id === 'string') compactionIds.add(p.compaction_response_id);
        break;
      case 'token_usage_record':
        // Usually repeats token_count; we only need the ones for compaction requests.
        if (typeof p.response_id === 'string' && p.usage && !Number.isNaN(ts))
          usageRecords.push({ ts, id: p.response_id, model: p.model, usage: p.usage });
        break;
      case 'event_msg': {
        if (p.type === 'thread_settings_applied') {
          const tier = p.thread_settings?.service_tier;
          if (typeof tier === 'string') fast = tier === 'priority' || tier === 'fast';
          break;
        }
        if (p.type !== 'token_count' || !p.info || Number.isNaN(ts)) break;
        const total: CodexTokens | undefined = p.info.total_token_usage;
        // Codex writes the same token_count more than once. Only a changed running total is new.
        const key = JSON.stringify(total ?? p.info.last_token_usage);
        if (key === lastTotalKey) break;
        lastTotalKey = key;
        const last: CodexTokens = p.info.last_token_usage ?? (total ? minus(total, lastTotal) : {});
        if (total) lastTotal = total;
        const dedupe = `codex:${d.timestamp}:${key}`;
        if (ctx.seenRequests.has(dedupe)) break;
        ctx.seenRequests.add(dedupe);
        if (typeof p.info.model === 'string') model = p.info.model;
        thread.calls.push({ ts, model: model || 'gpt-5', fast, cost: null, usage: toUsage(last) });
        break;
      }
      case 'response_item': {
        const kind = p.type;
        if (kind === 'function_call' || kind === 'custom_tool_call' || kind === 'local_shell_call') {
          const id = p.call_id ?? p.id;
          if (!id || ctx.seenTools.has(`codex:${id}`)) break;
          ctx.seenTools.add(`codex:${id}`);
          const args = kind === 'local_shell_call' ? p.action : parseArgs(p.arguments ?? p.input);
          pending.set(id, describeTool(kind === 'local_shell_call' ? 'local_shell' : String(p.name), args));
        } else if (kind === 'function_call_output' || kind === 'custom_tool_call_output') {
          const info = pending.get(p.call_id);
          if (!info || Number.isNaN(ts)) break;
          pending.delete(p.call_id);
          const size = measure(info.kind === 'command' ? commandOutput(p.output) : p.output);
          thread.tools.push({ ts, ...info, resultTokens: tokensFor(size), images: size.images });
        }
        break;
      }
    }
  }

  for (const r of usageRecords) {
    if (!compactionIds.has(r.id) || ctx.seenRequests.has(`codex:${r.id}`)) continue;
    ctx.seenRequests.add(`codex:${r.id}`);
    thread.calls.push({ ts: r.ts, model: r.model || model || 'gpt-5', fast, cost: null, usage: toUsage(r.usage) });
  }
  thread.project = projectName(thread.cwd);
  return thread;
}
