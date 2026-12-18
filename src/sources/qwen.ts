import { createReadStream, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { createInterface } from 'node:readline';
import type { Thread } from '../types.js';
import { describeTool, findFiles, measure, projectName, tokensFor, type ParseContext, type ToolInfo } from './common.js';

/**
 * Qwen Code (a Gemini CLI fork with its own recorder) writes one file per session:
 *   ~/.qwen/projects/<cwd with - for / >/chats/<session id>.jsonl
 * $QWEN_HOME replaces ~/.qwen; $QWEN_RUNTIME_DIR moves projects/ on its own.
 * Each line is a record {uuid, sessionId, timestamp, type, cwd, model, message, usageMetadata}.
 */
export function qwenDirs(): string[] {
  const base = process.env.QWEN_RUNTIME_DIR || process.env.QWEN_HOME || join(homedir(), '.qwen');
  return [join(base, 'projects')].filter((d) => existsSync(d));
}

export async function qwenFiles(sinceMs: number): Promise<string[]> {
  const out: string[] = [];
  for (const dir of qwenDirs())
    out.push(...(await findFiles(dir, (n) => n.endsWith('.jsonl'), sinceMs)).filter((f) => f.includes(`${sep}chats${sep}`)));
  return out;
}

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export async function readQwenFile(file: string, ctx: ParseContext): Promise<Thread> {
  const thread: Thread = {
    key: file,
    source: 'qwen',
    sessionId: '',
    cwd: '',
    project: '',
    sidechain: false,
    calls: [],
    tools: [],
    compactions: [],
  };
  const pending = new Map<string, ToolInfo & { ts: number }>();

  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    let d: any;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = Date.parse(d.timestamp);
    if (Number.isNaN(ts)) continue;
    thread.sessionId ||= d.sessionId ?? '';
    if (typeof d.cwd === 'string' && d.cwd) thread.cwd ||= d.cwd;
    const parts: any[] = Array.isArray(d.message?.parts) ? d.message.parts : [];

    if (d.type === 'assistant') {
      // Usage is also repeated in ui_telemetry records; the assistant record is the one to count.
      const u = d.usageMetadata;
      const key = `qwen:${d.uuid}`;
      if (u && !ctx.seenRequests.has(key)) {
        ctx.seenRequests.add(key);
        const cached = n(u.cachedContentTokenCount);
        thread.calls.push({
          ts,
          model: d.model || 'qwen',
          fast: false,
          cost: null,
          usage: {
            input: Math.max(0, n(u.promptTokenCount) - cached),
            cacheRead: cached,
            cacheWrite5m: 0,
            cacheWrite1h: 0,
            output: n(u.candidatesTokenCount) + n(u.thoughtsTokenCount),
          },
        });
      }
      for (const p of parts) {
        const fc = p?.functionCall;
        if (fc?.id && !ctx.seenTools.has(`qwen:${fc.id}`)) pending.set(fc.id, { ts, ...describeTool(String(fc.name), fc.args) });
      }
    } else if (d.type === 'tool_result') {
      for (const p of parts) {
        const fr = p?.functionResponse;
        const info = fr?.id ? pending.get(fr.id) : undefined;
        if (!info) continue;
        pending.delete(fr.id);
        ctx.seenTools.add(`qwen:${fr.id}`);
        const size = measure(fr.response?.output ?? fr.response?.error ?? fr.response);
        thread.tools.push({ ...info, ts, resultTokens: tokensFor(size), images: size.images });
      }
    } else if (d.type === 'system' && d.subtype === 'chat_compression') {
      thread.compactions.push(ts);
    }
  }
  thread.project = projectName(thread.cwd);
  return thread;
}
