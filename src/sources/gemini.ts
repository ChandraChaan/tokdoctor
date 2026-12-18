import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { Thread, Usage } from '../types.js';
import { describeTool, measure, projectName, tokensFor, type ParseContext } from './common.js';

/**
 * Gemini CLI keeps one file per session:
 *   ~/.gemini/tmp/<project>/chats/session-<time>-<id>.jsonl         (v0.39+, append-only)
 *   ~/.gemini/tmp/<project>/chats/session-<time>-<id>.json          (older, one JSON document)
 *   ~/.gemini/tmp/<project>/chats/<parent session>/<agent id>.jsonl (subagents)
 * <project> is a short name since v0.29 and a sha256 of the path before that. The real path is
 * in tmp/<project>/.project_root. $GEMINI_CLI_HOME replaces the home folder.
 */
export function geminiDirs(): string[] {
  const homes = [process.env.GEMINI_CLI_HOME || homedir(), join(homedir(), '.cache')];
  return [...new Set(homes.map((h) => join(h, '.gemini', 'tmp')))].filter((d) => existsSync(d));
}

const isSession = (name: string) => /^session-.+\.jsonl?$/.test(name);

export async function geminiFiles(sinceMs: number): Promise<string[]> {
  const out: string[] = [];
  const recent = (p: string) => {
    try {
      return statSync(p).mtimeMs >= sinceMs;
    } catch {
      return false;
    }
  };
  const list = (d: string) => {
    try {
      return readdirSync(d, { withFileTypes: true });
    } catch {
      return [];
    }
  };
  for (const tmp of geminiDirs())
    for (const project of list(tmp)) {
      if (!project.isDirectory()) continue;
      const chats = join(tmp, project.name, 'chats');
      for (const e of list(chats)) {
        const p = join(chats, e.name);
        if (e.isFile() && isSession(e.name) && recent(p)) out.push(p);
        // Subagents get their own files in a folder named after the parent session.
        else if (e.isDirectory())
          for (const s of list(p)) if (s.isFile() && s.name.endsWith('.jsonl') && recent(join(p, s.name))) out.push(join(p, s.name));
      }
    }
  return out;
}

/** The folder Gemini CLI was started in, for the session file at `file`. */
function projectRoot(file: string, firstPrompt: string): string {
  let dir = dirname(file);
  if (basename(dir) !== 'chats') dir = dirname(dir); // a subagent file sits one level deeper
  const projectDir = dirname(dir);
  try {
    const root = readFileSync(join(projectDir, '.project_root'), 'utf8').trim();
    if (root) return root;
  } catch {}
  try {
    const registry = JSON.parse(readFileSync(join(dirname(dirname(projectDir)), 'projects.json'), 'utf8'))?.projects ?? {};
    for (const [path, slug] of Object.entries(registry)) if (slug === basename(projectDir)) return path;
  } catch {}
  // Old hash-named folders: the first message lists the workspace.
  return /Workspace Directories:\*\*\s*\n\s*- (.+)/.exec(firstPrompt)?.[1]?.trim() ?? '';
}

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Gemini counts cached tokens inside `input`, and thinking separately from `output`. */
function toUsage(t: Record<string, unknown>): Usage {
  const cached = n(t.cached);
  return {
    input: Math.max(0, n(t.input) - cached) + n(t.tool),
    cacheRead: cached,
    cacheWrite5m: 0,
    cacheWrite1h: 0,
    output: n(t.output) + n(t.thoughts),
  };
}

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('')
      : '';

/** Tool output inside a functionResponse part, minus the shell tool's "Output: " label. */
function toolOutput(result: unknown): unknown {
  if (!Array.isArray(result)) return result;
  const parts = result.map((p) => {
    const r = p?.functionResponse?.response;
    const out = r?.output ?? r?.error ?? r;
    return typeof out === 'string' ? out.replace(/^Output: /, '') : out;
  });
  return parts.length === 1 ? parts[0] : parts;
}

export async function readGeminiFile(file: string, ctx: ParseContext): Promise<Thread> {
  const raw = await readFile(file, 'utf8');
  const thread: Thread = {
    key: file,
    source: 'gemini',
    sessionId: '',
    cwd: '',
    project: '',
    sidechain: basename(dirname(file)) !== 'chats',
    calls: [],
    tools: [],
    compactions: [],
  };

  // Every change to a message appends it again with the same id. Keep the last copy.
  const messages = new Map<string, any>();
  const keep = (m: any) => {
    if (m && typeof m.id === 'string') messages.set(m.id, m);
  };
  const meta = (d: any) => {
    if (typeof d?.sessionId === 'string') thread.sessionId ||= d.sessionId;
    if (d?.kind === 'subagent') thread.sidechain = true;
  };

  if (file.endsWith('.json') || raw.trimStart().startsWith('{\n')) {
    // Older Gemini CLI: one JSON document, rewritten on every update.
    try {
      const doc = JSON.parse(raw);
      meta(doc);
      for (const m of doc.messages ?? []) keep(m);
    } catch {}
  } else {
    for (const line of raw.split('\n')) {
      if (!line) continue;
      let d: any;
      try {
        d = JSON.parse(line);
      } catch {
        continue; // a half-written last line
      }
      if (d.$set) {
        meta(d.$set);
        // v0.39-v0.63 wrote whole-history snapshots after compression. Messages already seen win.
        for (const m of d.$set.messages ?? []) if (!messages.has(m?.id)) keep(m);
      } else if (d.$patch || d.$rewindTo) {
        // History edits. Tokens already spent stay spent, so nothing to undo here.
      } else if (typeof d.id === 'string' && d.type) keep(d);
      else meta(d);
    }
  }

  let firstPrompt = '';
  for (const m of messages.values()) {
    const ts = Date.parse(m.timestamp);
    if (m.type === 'user') {
      const text = textOf(m.content);
      if (!firstPrompt && text.includes('<session_context>')) firstPrompt = text;
      if (text.includes('<state_snapshot>') && !Number.isNaN(ts)) thread.compactions.push(ts);
      continue;
    }
    if (m.type !== 'gemini') continue;
    if (m.tokens && typeof m.tokens === 'object' && !Number.isNaN(ts)) {
      const key = `gemini:${thread.sessionId}:${m.id}`;
      if (!ctx.seenRequests.has(key)) {
        ctx.seenRequests.add(key);
        thread.calls.push({ ts, model: m.model || 'gemini', fast: false, cost: null, usage: toUsage(m.tokens) });
      }
    }
    for (const call of m.toolCalls ?? []) {
      if (!call?.id || call.result === undefined || ctx.seenTools.has(`gemini:${call.id}`)) continue;
      ctx.seenTools.add(`gemini:${call.id}`);
      const size = measure(toolOutput(call.result));
      const when = Date.parse(call.timestamp);
      thread.tools.push({
        ts: Number.isNaN(when) ? ts : when,
        ...describeTool(String(call.name), call.args),
        resultTokens: tokensFor(size),
        images: size.images,
      });
    }
  }

  thread.cwd = projectRoot(file, firstPrompt);
  thread.project = projectName(thread.cwd);
  return thread;
}
