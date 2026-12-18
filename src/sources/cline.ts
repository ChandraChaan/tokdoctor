import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { Source, Thread, Usage } from '../types.js';
import { describeTool, findFiles, measure, projectName, tokensFor, type ParseContext, type ToolInfo } from './common.js';

/**
 * Cline, Roo Code and Kilo Code (before 7) are one family. They keep a folder per task inside
 * the editor's extension storage:
 *   <VS Code user data>/User/globalStorage/<extension id>/tasks/<task id>/
 *     ui_messages.json              what the chat panel shows; each request's usage is in here
 *     api_conversation_history.json what the model was sent; tool results are in here
 * Cline 4 moved to its own SDK and writes ~/.cline/data/sessions/<id>/<id>.messages.json instead.
 * Kilo Code 7 is an OpenCode fork; that one is read in opencode.ts.
 */
const EXTENSIONS: Record<string, Source> = {
  'saoudrizwan.claude-dev': 'cline',
  'rooveterinaryinc.roo-cline': 'roo',
  'rooveterinaryinc.roo-code': 'roo',
  'rooveterinaryinc.roo-code-nightly': 'roo',
  'roovscode.roo-cline': 'roo',
  'roovscode.roo-code': 'roo',
  'kilocode.kilo-code': 'kilo',
};

// VS Code and the editors built on it, each with its own user data folder.
const EDITORS = ['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf', 'Code - OSS', 'Trae', 'Kiro', 'Positron'];

function globalStorageDirs(): string[] {
  const home = homedir();
  const base =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : process.platform === 'win32'
        ? process.env.APPDATA || join(home, 'AppData', 'Roaming')
        : process.env.XDG_CONFIG_HOME || join(home, '.config');
  const dirs = EDITORS.map((e) => join(base, e, 'User', 'globalStorage'));
  // Remote, WSL and dev-container sessions keep the extension's data on that machine.
  for (const server of ['.vscode-server', '.vscode-server-insiders', '.cursor-server', '.windsurf-server'])
    dirs.push(join(home, server, 'data', 'User', 'globalStorage'));
  return dirs.filter((d) => existsSync(d));
}

const clineDataDir = () => process.env.CLINE_DATA_DIR || join(process.env.CLINE_DIR || join(homedir(), '.cline'), 'data');

function taskRoots(source: Source): string[] {
  const roots: string[] = [];
  for (const g of globalStorageDirs())
    for (const [ext, s] of Object.entries(EXTENSIONS)) if (s === source) roots.push(join(g, ext, 'tasks'));
  // Cline's CLI and JetBrains plugin before version 4.
  if (source === 'cline') roots.push(join(clineDataDir(), 'tasks'));
  return roots.filter((d) => existsSync(d));
}

const mtime = (p: string) => {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return 0;
  }
};

function taskFiles(source: Source, sinceMs: number): string[] {
  const out: string[] = [];
  for (const root of taskRoots(source)) {
    let tasks;
    try {
      tasks = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const t of tasks) {
      if (!t.isDirectory()) continue;
      const ui = join(root, t.name, 'ui_messages.json');
      if (mtime(ui) >= sinceMs || mtime(join(root, t.name, 'api_conversation_history.json')) >= sinceMs)
        if (existsSync(ui)) out.push(ui);
    }
  }
  return out;
}

export async function clineFiles(sinceMs: number): Promise<string[]> {
  const sessions = process.env.CLINE_SESSION_DATA_DIR || join(clineDataDir(), 'sessions');
  const sdk = existsSync(sessions) ? await findFiles(sessions, (n) => n.endsWith('.messages.json'), sinceMs) : [];
  return [...taskFiles('cline', sinceMs), ...sdk];
}
export const rooFiles = async (sinceMs: number) => taskFiles('roo', sinceMs);
export const kiloTaskFiles = async (sinceMs: number) => taskFiles('kilo', sinceMs);

// ------------------------------------------------------------------ helpers

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const parse = (text: string | undefined): any => {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
const readText = (p: string) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return undefined;
  }
};

function newThread(source: Source, key: string, sessionId: string, cwd: string, sidechain: boolean): Thread {
  return { key, source, sessionId, cwd, project: projectName(cwd), sidechain, calls: [], tools: [], compactions: [] };
}

function addTool(t: Thread, ctx: ParseContext, key: string, ts: number, info: ToolInfo, output: unknown) {
  if (ctx.seenTools.has(key) || !ts) return;
  ctx.seenTools.add(key);
  const size = measure(output);
  t.tools.push({ ...info, ts, resultTokens: tokensFor(size), images: size.images });
}

/** Cline 4's own tools return [{query, result, error, success}]. */
const toolOutput = (content: unknown) =>
  Array.isArray(content)
    ? content.map((x) =>
        x && typeof x === 'object' && ('result' in x || 'error' in x)
          ? {
              type: 'text',
              text: [x.result, x.error].map((v: unknown) => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v))).join(''),
            }
          : x,
      )
    : content;

// ------------------------------------------------------------------ task folders (Cline 3, Roo, Kilo 4-5)

const sourceOf = (file: string): Source => {
  for (const [ext, s] of Object.entries(EXTENSIONS)) if (file.includes(ext)) return s;
  return 'cline';
};

const taskHistories = new Map<string, any[]>();
function taskHistoryEntry(tasksDir: string, id: string): any {
  const file = join(tasksDir, '..', 'state', 'taskHistory.json');
  if (!taskHistories.has(file)) taskHistories.set(file, parse(readText(file)) ?? []);
  return taskHistories.get(file)!.find((h: any) => h?.id === id);
}

/** Roo doesn't save the model with each request; it is in the <model> line it sends each turn. */
function modelTimeline(api: any[]): Array<{ ts: number; model: string }> {
  const out: Array<{ ts: number; model: string }> = [];
  for (const m of api) {
    if (m?.role !== 'user') continue;
    const text = JSON.stringify(m.content ?? '');
    const model = /<model>([^<]+)<\/model>/.exec(text)?.[1]?.trim();
    if (model) out.push({ ts: n(m.ts), model });
  }
  return out;
}

function taskUsage(info: any, cacheInInput: boolean): Usage {
  const cacheRead = n(info.cacheReads);
  const cacheWrite = n(info.cacheWrites);
  let input = n(info.tokensIn);
  // Roo and Kilo count cached tokens inside tokensIn; Cline doesn't (except for generic
  // OpenAI-compatible providers). If tokensIn is smaller than the cache, it can't include it.
  if (cacheInInput && input >= cacheRead + cacheWrite) input -= cacheRead + cacheWrite;
  return { input, output: n(info.tokensOut), cacheRead, cacheWrite5m: cacheWrite, cacheWrite1h: 0 };
}

const hasUsage = (info: any) => info && ['tokensIn', 'tokensOut', 'cacheReads', 'cacheWrites', 'cost'].some((k) => n(info[k]) > 0);

function readTaskFolder(file: string, ui: any[], ctx: ParseContext): Thread[] {
  const source = sourceOf(file);
  const dir = dirname(file);
  const id = basename(dir);
  const apiText = readText(join(dir, 'api_conversation_history.json'));
  const api: any[] = parse(apiText) ?? [];
  const meta = parse(readText(join(dir, 'history_item.json'))) ?? {};
  const history = source === 'cline' ? taskHistoryEntry(dirname(dir), id) : undefined;

  let cwd = meta.workspace ?? history?.cwdOnTaskInitialization ?? '';
  if (!cwd && apiText) {
    const m = /# Current (?:Working|Workspace) Directory \((.+?)\) Files/.exec(apiText);
    if (m) cwd = m[1].replace(/\\\\/g, '\\');
  }
  const main = newThread(source, file, id, cwd, Boolean(meta.parentTaskId));
  // Usage that came in one lump (subagents, or requests rolled up by a checkpoint restore):
  // kept apart so it doesn't look like one huge request in the main conversation.
  const lumps = newThread(source, `${file}#rolled-up`, id, cwd, true);

  const timeline = modelTimeline(api);
  const modelAt = (ts: number, own?: string) => {
    if (own) return own;
    let found = timeline[0]?.model;
    for (const e of timeline) if (e.ts <= ts + 5_000) found = e.model;
    return found ?? history?.modelId ?? 'unknown';
  };

  for (const m of ui) {
    const ts = n(m?.ts);
    if (!ts) continue;
    if (m.say === 'condense_context' || m.ask === 'condense' || m.say === 'sliding_window_truncation') {
      main.compactions.push(ts);
      continue;
    }
    const kind = m.say;
    if (m.type !== 'say' || !['api_req_started', 'deleted_api_reqs', 'subagent_usage'].includes(kind)) continue;
    const info = parse(m.text);
    if (!hasUsage(info)) continue;
    const key = `${source}:${id}:${ts}:${kind}`;
    if (ctx.seenRequests.has(key)) continue;
    ctx.seenRequests.add(key);
    const cacheInInput = source !== 'cline' || m.modelInfo?.providerId === 'openai';
    const cost = n(info.cost);
    (kind === 'api_req_started' ? main : lumps).calls.push({
      ts,
      model: modelAt(ts, m.modelInfo?.modelId),
      fast: false,
      cost: null,
      usage: taskUsage(info, cacheInInput),
      ...(cost > 0 ? { reportedCost: cost } : {}),
    });
  }

  // Tool results, exactly as the model got them.
  const pending = new Map<string, ToolInfo>();
  let lastTs = 0;
  for (const m of api) {
    const ts = n(m?.ts) || lastTs;
    lastTs = ts;
    const blocks: any[] = Array.isArray(m?.content) ? m.content : typeof m?.content === 'string' ? [{ type: 'text', text: m.content }] : [];
    if (m?.role === 'assistant') {
      for (const b of blocks) if (b?.type === 'tool_use' && b.id) pending.set(b.id, describeTool(String(b.name), b.input));
      continue;
    }
    blocks.forEach((b, i) => {
      if (b?.type === 'tool_result') {
        const info = pending.get(b.tool_use_id) ?? describeTool(String(b.name ?? 'tool'), undefined);
        pending.delete(b.tool_use_id);
        addTool(main, ctx, `${source}:${id}:${b.tool_use_id ?? `${ts}:${i}`}`, ts, info, b.content);
        return;
      }
      // Older tasks sent tools as XML; the results come back as "[read_file for 'x'] Result:".
      const xml = b?.type === 'text' && typeof b.text === 'string' ? /^\[(\w+) for '([^']*)'\] Result:/.exec(b.text) : null;
      if (xml) addTool(main, ctx, `${source}:${id}:${ts}:${i}`, ts, describeTool(xml[1], { path: xml[2], command: xml[2], pattern: xml[2] }), b.text);
    });
  }
  return [main, lumps];
}

// ------------------------------------------------------------------ Cline 4 sessions

function readSdkSession(file: string, data: any, ctx: ParseContext): Thread {
  const dir = dirname(file);
  const id: string = data.sessionId ?? basename(file, '.messages.json');
  // Subagents' files sit in the root session's folder; the manifest is the root's.
  const manifest = parse(readText(join(dir, `${id}.json`))) ?? parse(readText(join(dir, `${basename(dir)}.json`))) ?? {};
  const cwd = manifest.cwd ?? manifest.workspace_root ?? '';
  const sidechain = (data.agent && data.agent !== 'lead') || Boolean(manifest.parent_session_id) || id !== basename(dir);
  const t = newThread('cline', file, id, cwd, sidechain);
  const pending = new Map<string, ToolInfo>();
  for (const m of Array.isArray(data.messages) ? data.messages : []) {
    const ts = n(m?.ts);
    const blocks: any[] = Array.isArray(m?.content) ? m.content : [];
    if (m?.metadata?.kind === 'compaction' && ts) t.compactions.push(ts);
    if (m?.role === 'assistant') {
      const u = m.metrics;
      // A task from Cline 3 that was resumed in 4 gets one fake message holding the old totals,
      // with no time and provider "unknown". The old task folder has the real requests.
      if (u && ts && m.modelInfo?.provider !== 'unknown') {
        const key = `cline:${id}:${m.id ?? ts}`;
        if (!ctx.seenRequests.has(key)) {
          ctx.seenRequests.add(key);
          const cacheRead = n(u.cacheReadTokens);
          const cacheWrite = n(u.cacheWriteTokens);
          const cost = n(u.cost);
          t.calls.push({
            ts,
            model: m.modelInfo?.id || manifest.model || 'unknown',
            fast: false,
            cost: null,
            // inputTokens includes the cached tokens here.
            usage: { input: Math.max(0, n(u.inputTokens) - cacheRead - cacheWrite), cacheRead, cacheWrite5m: cacheWrite, cacheWrite1h: 0, output: n(u.outputTokens) },
            ...(cost > 0 ? { reportedCost: cost } : {}),
          });
        }
      }
      for (const b of blocks) if (b?.type === 'tool_use' && b.id) pending.set(b.id, describeTool(String(b.name), b.input));
      continue;
    }
    for (const b of blocks) {
      if (b?.type !== 'tool_result') continue;
      const info = pending.get(b.tool_use_id) ?? describeTool(String(b.name ?? 'tool'), undefined);
      pending.delete(b.tool_use_id);
      addTool(t, ctx, `cline:${id}:${b.tool_use_id}`, ts, info, toolOutput(b.content));
    }
  }
  return t;
}

export async function readClineFile(file: string, ctx: ParseContext): Promise<Thread[]> {
  const data = JSON.parse(await readFile(file, 'utf8'));
  if (Array.isArray(data)) return readTaskFolder(file, data, ctx);
  return [readSdkSession(file, data, ctx)];
}
