import { createReadStream, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { createInterface } from 'node:readline';
import type { Thread } from '../types.js';
import { describeTool, findFiles, measure, projectName, tokensFor, type ParseContext, type ToolInfo } from './common.js';

/** Claude Code keeps one JSONL file per session under <config>/projects/<encoded-cwd>/. */
export function claudeDirs(): string[] {
  const env = process.env.CLAUDE_CONFIG_DIR;
  const roots = env
    ? env.split(',').map((s) => s.trim()).filter(Boolean)
    : [join(homedir(), '.config', 'claude'), join(homedir(), '.claude')];
  return roots.map((r) => join(r, 'projects')).filter((d) => existsSync(d));
}

export async function claudeFiles(sinceMs: number): Promise<string[]> {
  const files: string[] = [];
  for (const dir of claudeDirs()) files.push(...(await findFiles(dir, (n) => n.endsWith('.jsonl'), sinceMs)));
  return files;
}

export async function readClaudeFile(file: string, ctx: ParseContext): Promise<Thread> {
  const thread: Thread = {
    key: file,
    source: 'claude',
    sessionId: '',
    cwd: '',
    project: '',
    sidechain: file.includes(`${sep}subagents${sep}`),
    calls: [],
    tools: [],
    compactions: [],
  };
  const pending = new Map<string, ToolInfo>();
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });

  for await (const line of rl) {
    // Most lines are bookkeeping. Only parse what can matter; the cheap substring test
    // can give false positives (e.g. a log file read by the agent), so we re-check after parsing.
    if (
      !line.includes('"type":"assistant"') &&
      !line.includes('"tool_result"') &&
      !line.includes('"compact_boundary"')
    )
      continue;
    let d: any;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = Date.parse(d.timestamp);
    if (Number.isNaN(ts)) continue;
    if (!thread.cwd && typeof d.cwd === 'string') thread.cwd = d.cwd;
    if (!thread.sessionId && typeof d.sessionId === 'string') thread.sessionId = d.sessionId;

    if (d.type === 'assistant' && d.message) {
      const m = d.message;
      if (d.isSidechain) thread.sidechain = true;
      const reqKey: string | undefined = d.requestId ?? m.id;
      // One API response is written as several lines (one per content block) with the same
      // usage. Resumed sessions can repeat old lines in a new file. Count each request once.
      if (m.usage && m.model && m.model !== '<synthetic>' && reqKey && !ctx.seenRequests.has(reqKey)) {
        ctx.seenRequests.add(reqKey);
        const u = m.usage;
        // The advisor model's tokens are reported separately, inside usage.iterations.
        for (const it of Array.isArray(u.iterations) ? u.iterations : []) {
          if (it?.type !== 'advisor_message') continue;
          thread.calls.push({
            ts,
            model: it.model ?? d.advisorModel ?? m.model,
            fast: false,
            cost: null,
            usage: {
              input: it.input_tokens ?? 0,
              output: it.output_tokens ?? 0,
              cacheRead: it.cache_read_input_tokens ?? 0,
              cacheWrite1h: it.cache_creation?.ephemeral_1h_input_tokens ?? 0,
              cacheWrite5m: it.cache_creation ? (it.cache_creation.ephemeral_5m_input_tokens ?? 0) : (it.cache_creation_input_tokens ?? 0),
            },
          });
        }
        const write = u.cache_creation_input_tokens ?? 0;
        const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
        const w5m = u.cache_creation ? (u.cache_creation.ephemeral_5m_input_tokens ?? 0) : write;
        thread.calls.push({
          ts,
          model: m.model,
          fast: u.speed === 'fast',
          cost: null,
          usage: {
            input: u.input_tokens ?? 0,
            output: u.output_tokens ?? 0,
            cacheRead: u.cache_read_input_tokens ?? 0,
            cacheWrite1h: w1h,
            cacheWrite5m: w5m + Math.max(0, write - w1h - w5m),
          },
        });
      }
      if (Array.isArray(m.content)) {
        for (const b of m.content) {
          if (b?.type === 'tool_use' && b.id && !ctx.seenTools.has(b.id)) {
            ctx.seenTools.add(b.id);
            pending.set(b.id, describeTool(String(b.name), b.input));
          }
        }
      }
    } else if (d.type === 'user' && Array.isArray(d.message?.content)) {
      for (const b of d.message.content) {
        if (b?.type !== 'tool_result') continue;
        const info = pending.get(b.tool_use_id);
        if (!info) continue;
        pending.delete(b.tool_use_id);
        const size = measure(b.content);
        thread.tools.push({ ts, ...info, resultTokens: tokensFor(size), images: size.images });
      }
    } else if (d.type === 'system' && d.subtype === 'compact_boundary') {
      thread.compactions.push(ts);
    }
  }
  thread.project = projectName(thread.cwd);
  return thread;
}
