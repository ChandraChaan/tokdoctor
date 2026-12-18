import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Thread, Usage } from '../types.js';
import { describeTool, findFiles, measure, projectName, tokensFor, type ParseContext, type ToolInfo } from './common.js';

/**
 * GitHub Copilot CLI writes one event log per session:
 *   ~/.copilot/session-state/<session id>/events.jsonl   ($COPILOT_HOME replaces ~/.copilot)
 * Versions before 0.0.380 wrote session-state/<session id>.jsonl, and very old ones kept
 * everything under $XDG_STATE_HOME/.copilot.
 *
 * Since 1.0.94 every model call is saved as a session.usage_record event. Older logs only
 * have the totals written at shutdown, so for those we fall back to one entry per model.
 */
export function copilotDirs(): string[] {
  const roots = [process.env.COPILOT_HOME || join(homedir(), '.copilot')];
  if (process.env.XDG_STATE_HOME) roots.push(join(process.env.XDG_STATE_HOME, '.copilot'));
  return [...new Set(roots.map((r) => join(r, 'session-state')))].filter((d) => existsSync(d));
}

export async function copilotFiles(sinceMs: number): Promise<string[]> {
  const out: string[] = [];
  for (const dir of copilotDirs())
    out.push(
      ...(await findFiles(dir, (n) => n.endsWith('.jsonl'), sinceMs)).filter((f) => {
        const name = basename(f);
        // <id>/events.jsonl, rotated <id>/events.<n>.jsonl, or the old flat <id>.jsonl
        return /^events(\.\d+)?\.jsonl$/.test(name) || dirname(f) === dir;
      }),
    );
  return out;
}

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** inputTokens includes cached tokens, both read and written. */
function toUsage(u: any): Usage {
  const cacheRead = n(u.cacheReadTokens);
  const cacheWrite = n(u.cacheWriteTokens);
  return {
    input: Math.max(0, n(u.inputTokens) - cacheRead - cacheWrite),
    cacheRead,
    cacheWrite5m: cacheWrite,
    cacheWrite1h: 0,
    output: n(u.outputTokens),
  };
}

function cwdFromWorkspace(file: string): string {
  try {
    return /^cwd:\s*['"]?(.+?)['"]?\s*$/m.exec(readFileSync(join(dirname(file), 'workspace.yaml'), 'utf8'))?.[1] ?? '';
  } catch {
    return '';
  }
}

export async function readCopilotFile(file: string, ctx: ParseContext): Promise<Thread[]> {
  let sessionId = '';
  let cwd = '';
  // Subagents write into the parent's file, tagged with agentId. Each gets its own thread,
  // because its context is separate from the parent's.
  const threads = new Map<string, Thread>();
  const thread = (agentId: string | undefined): Thread => {
    const key = agentId ?? '';
    let t = threads.get(key);
    if (!t) {
      t = {
        key: agentId ? `${file}#${agentId}` : file,
        source: 'copilot',
        sessionId: '',
        cwd: '',
        project: '',
        sidechain: Boolean(agentId),
        calls: [],
        tools: [],
        compactions: [],
      };
      threads.set(key, t);
    }
    return t;
  };
  thread(undefined);

  const pending = new Map<string, ToolInfo>();
  let records = 0;
  let compactionRecords = 0;
  const compactionUsage: Array<{ id: string; ts: number; agentId?: string; u: any }> = [];
  let totals: { id: string; ts: number; metrics: Record<string, any> } | undefined;

  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    // Copies replayed at the top of a rotated log. The originals are in the older file.
    if (e.checkpoint) continue;
    const ts = Date.parse(e.occurredAt ?? e.timestamp);
    if (Number.isNaN(ts)) continue;
    const d = e.data ?? {};

    switch (e.type) {
      case 'session.start':
      case 'session.resume':
        sessionId ||= d.sessionId ?? '';
        cwd ||= d.context?.cwd ?? '';
        break;
      case 'session.usage_record': {
        const u = d.usage ?? {};
        records++;
        if (/compaction/.test(u.interactionType ?? '')) compactionRecords++;
        const a = u.accounting;
        const key = a?.sourceSessionId && a.sequence != null ? `copilot:${a.sourceSessionId}:${a.sequence}` : `copilot:${e.id}`;
        if (ctx.seenRequests.has(key)) break;
        ctx.seenRequests.add(key);
        thread(e.agentId).calls.push({ ts, model: u.model || 'unknown', fast: false, cost: null, usage: toUsage(u) });
        break;
      }
      case 'tool.execution_start':
        if (d.toolCallId) pending.set(d.toolCallId, describeTool(String(d.toolName ?? d.mcpToolName ?? ''), d.arguments));
        break;
      case 'tool.execution_complete': {
        const info = pending.get(d.toolCallId);
        if (!info || ctx.seenTools.has(`copilot:${d.toolCallId}`)) break;
        pending.delete(d.toolCallId);
        ctx.seenTools.add(`copilot:${d.toolCallId}`);
        const size = measure(d.result?.content ?? d.error?.message);
        thread(e.agentId).tools.push({ ...info, ts, resultTokens: tokensFor(size), images: size.images });
        break;
      }
      case 'session.compaction_complete':
        if (d.success === false) break;
        thread(e.agentId).compactions.push(ts);
        if (d.compactionTokensUsed) compactionUsage.push({ id: e.id, ts, agentId: e.agentId, u: d.compactionTokensUsed });
        break;
      case 'session.shutdown':
        // Running totals: the last one has everything.
        if (d.modelMetrics) totals = { id: e.id, ts, metrics: d.modelMetrics };
        break;
      case 'session.usage_checkpoint':
        if (!totals && d.accountingSnapshot?.modelMetrics) totals = { id: e.id, ts, metrics: d.accountingSnapshot.modelMetrics };
        break;
    }
  }

  // Compaction calls are logged on their own. Count them unless they also came as usage records.
  if (!compactionRecords)
    for (const c of compactionUsage) {
      const key = `copilot:compaction:${c.id}`;
      if (ctx.seenRequests.has(key)) continue;
      ctx.seenRequests.add(key);
      thread(c.agentId).calls.push({ ts: c.ts, model: c.u.model || 'unknown', fast: false, cost: null, usage: toUsage(c.u) });
    }

  // Logs from before 1.0.94 have no per-call records, only totals per model.
  if (!records && totals) {
    sessionId ||= basename(dirname(file));
    for (const [model, m] of Object.entries(totals.metrics)) {
      const key = `copilot:total:${sessionId}:${model}`;
      if (ctx.seenRequests.has(key)) continue;
      ctx.seenRequests.add(key);
      thread(undefined).calls.push({ ts: totals.ts, model, fast: false, cost: null, usage: toUsage(m?.usage ?? {}) });
    }
  }

  sessionId ||= basename(file) === 'events.jsonl' || /^events\.\d+\.jsonl$/.test(basename(file)) ? basename(dirname(file)) : basename(file, '.jsonl');
  cwd ||= cwdFromWorkspace(file);
  for (const t of threads.values()) {
    t.sessionId = sessionId;
    t.cwd = cwd;
    t.project = projectName(cwd);
  }
  return [...threads.values()];
}
