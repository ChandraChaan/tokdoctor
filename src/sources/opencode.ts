import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import type { Source, Thread, Usage } from '../types.js';
import { describeTool, measure, projectName, tokensFor, type ParseContext } from './common.js';

/**
 * OpenCode keeps everything in one SQLite database:
 *   $XDG_DATA_HOME/opencode/opencode.db   (default ~/.local/share/opencode, on every OS; $OPENCODE_DB overrides)
 * 2.x tables: session_v2, session_message, session_part. 1.x tables: session, message, part.
 * 2.x upgrades a 1.x database in place and keeps the message ids, so both can hold the same session.
 * Before 1.2 it used JSON files under storage/, which are never deleted.
 *
 * Kilo Code 7 is an OpenCode fork with the 1.x tables, at ~/.local/share/kilo/kilo.db ($KILO_DB).
 *
 * Reading SQLite needs node:sqlite (built into Node 22.13+), so there are no dependencies to install.
 */
interface DbTool {
  source: Source;
  dirName: string;
  dbFile: string;
  dbEnv: string;
}
const OPENCODE: DbTool = { source: 'opencode', dirName: 'opencode', dbFile: 'opencode.db', dbEnv: 'OPENCODE_DB' };
const KILO: DbTool = { source: 'kilo', dirName: 'kilo', dbFile: 'kilo.db', dbEnv: 'KILO_DB' };

const dataDirs = (tool: DbTool): string[] => {
  const dirs = [join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), tool.dirName)];
  // Kilo's changelog says %APPDATA% on Windows; its code says ~/.local/share. Look in both.
  if (process.platform === 'win32' && process.env.APPDATA) dirs.push(join(process.env.APPDATA, tool.dirName));
  return dirs;
};

function dbPaths(tool: DbTool): string[] {
  const custom = process.env[tool.dbEnv];
  if (custom) return [isAbsolute(custom) ? custom : join(dataDirs(tool)[0], custom)];
  return dataDirs(tool).map((d) => join(d, tool.dbFile));
}

const mtime = (p: string) => {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return 0;
  }
};
const list = (d: string) => {
  try {
    return readdirSync(d, { withFileTypes: true });
  } catch {
    return [];
  }
};

async function dbToolFiles(tool: DbTool, sinceMs: number): Promise<string[]> {
  const out: string[] = [];
  let haveDb = false;
  for (const db of dbPaths(tool)) {
    if (!existsSync(db)) continue;
    haveDb = true;
    // Recent writes may still sit in the -wal file.
    if (Math.max(mtime(db), mtime(`${db}-wal`)) >= sinceMs) out.push(db);
  }
  // Kilo copies its old JSON files into kilo.db and leaves them behind. OpenCode never deletes
  // them either, but it only imported them on some versions, so for OpenCode we read both
  // and skip sessions the database already has.
  if (tool.source === 'kilo' && haveDb) return out;
  for (const data of dataDirs(tool)) {
    const storage = join(data, 'storage');
    for (const project of list(join(storage, 'session'))) {
      if (!project.isDirectory()) continue;
      const dir = join(storage, 'session', project.name);
      for (const f of list(dir)) {
        if (!f.isFile() || !f.name.endsWith('.json')) continue;
        const id = basename(f.name, '.json');
        if (Math.max(mtime(join(dir, f.name)), mtime(join(storage, 'message', id))) >= sinceMs) out.push(join(dir, f.name));
      }
    }
  }
  return out;
}

export const opencodeFiles = (sinceMs: number) => dbToolFiles(OPENCODE, sinceMs);
export const kiloFiles = (sinceMs: number) => dbToolFiles(KILO, sinceMs);

// ------------------------------------------------------------------ shared

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const json = (s: unknown): any => {
  if (typeof s !== 'string') return s ?? {};
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
};

/** Before 1.3.16, `output` already included reasoning for most providers. */
function reasoningSeparate(version: string | undefined): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '');
  if (!m) return true;
  const [a, b, c] = m.slice(1).map(Number);
  return a > 1 || (a === 1 && (b > 3 || (b === 3 && c >= 16)));
}

function toUsage(t: any, version: string | undefined): Usage {
  return {
    input: n(t?.input),
    output: n(t?.output) + (reasoningSeparate(version) ? n(t?.reasoning) : 0),
    cacheRead: n(t?.cache?.read),
    cacheWrite5m: n(t?.cache?.write),
    cacheWrite1h: 0,
  };
}

function newThread(source: Source, id: string, cwd: string, parent: unknown): Thread {
  return {
    key: `${source}:${id}`,
    source,
    sessionId: id,
    cwd,
    project: projectName(cwd),
    sidechain: Boolean(parent),
    calls: [],
    tools: [],
    compactions: [],
  };
}

function addCall(thread: Thread, ctx: ParseContext, id: string, ts: number, model: string, usage: Usage, cost: unknown) {
  const key = `${thread.source}:${id}`;
  if (ctx.seenRequests.has(key) || !ts) return;
  ctx.seenRequests.add(key);
  const reported = n(cost);
  thread.calls.push({ ts, model: model || 'unknown', fast: false, cost: null, usage, ...(reported > 0 ? { reportedCost: reported } : {}) });
}

function addTool(thread: Thread, ctx: ParseContext, id: string, ts: number, name: string, input: unknown, output: unknown) {
  const key = `${thread.source}:${id}`;
  if (!id || ctx.seenTools.has(key) || !ts) return;
  ctx.seenTools.add(key);
  const size = measure(output);
  thread.tools.push({ ts, ...describeTool(name, input as Record<string, unknown>), resultTokens: tokensFor(size), images: size.images });
}

interface Step {
  id: string;
  ts: number;
  data: any;
}

// 1.x rows and the old JSON files share one shape. Each request ends with a step-finish part.
// A message usually holds one step, but Kilo can put several in one message and then keeps
// only the last step's tokens on the message, so the parts are the better source.
function v1Message(thread: Thread, ctx: ParseContext, id: string, data: any, version: string | undefined, steps: Step[] = []) {
  if (data.role !== 'assistant') return;
  const ts = n(data.time?.completed) || n(data.time?.created);
  if (data.summary) thread.compactions.push(ts);
  if (!thread.cwd && data.path?.cwd) {
    thread.cwd = data.path.cwd;
    thread.project = projectName(thread.cwd);
  }
  if (!steps.length) {
    addCall(thread, ctx, id, ts, data.modelID, toUsage(data.tokens, version), data.cost);
    return;
  }
  for (const s of steps)
    addCall(thread, ctx, s.id, n(s.data.time?.end) || s.ts || ts, s.data.model?.modelID || data.modelID, toUsage(s.data.tokens, version), s.data.cost);
}

function v1Part(thread: Thread, ctx: ParseContext, data: any, fallbackTs: number) {
  if (data.type === 'compaction') thread.compactions.push(fallbackTs);
  if (data.type !== 'tool') return;
  const s = data.state ?? {};
  if (s.status !== 'completed' && s.status !== 'error') return;
  addTool(thread, ctx, data.callID, n(s.time?.end) || fallbackTs, String(data.tool), s.input, s.output ?? s.error);
}

/** 2.x tool output is a list of blocks; images come as file blocks. */
const v2Output = (state: any) =>
  Array.isArray(state?.content)
    ? state.content.map((b: any) => (b?.type === 'file' && /^image\//.test(b.mime ?? '') ? { type: 'image' } : b))
    : (state?.error?.message ?? state?.error);

// ------------------------------------------------------------------ SQLite

let sqlite: any;
async function loadSqlite(): Promise<any> {
  if (sqlite !== undefined) return sqlite;
  // Node 22-25 print an "experimental" warning on first use. It's noise for our users.
  const emit = process.emitWarning;
  process.emitWarning = ((w: unknown, ...rest: unknown[]) => {
    if (/sqlite/i.test(String((w as Error)?.message ?? w))) return;
    return (emit as (...a: unknown[]) => void).call(process, w, ...rest);
  }) as typeof process.emitWarning;
  try {
    const name = 'node:sqlite';
    sqlite = await import(name);
  } catch {
    sqlite = null;
  } finally {
    process.emitWarning = emit;
  }
  return sqlite;
}

function withDb<T>(mod: any, path: string, fn: (db: any) => T): T {
  const Db = mod.DatabaseSync ?? mod.Database;
  try {
    const db = new Db(path, { readOnly: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  } catch {
    // Can't open it read-only in place (no -shm file, folder not writable): read a copy.
    const dir = mkdtempSync(join(tmpdir(), 'tokdoctor-opencode-'));
    try {
      for (const s of ['', '-wal', '-shm']) if (existsSync(path + s)) copyFileSync(path + s, join(dir, `opencode.db${s}`));
      const db = new Db(join(dir, 'opencode.db'), { readOnly: true });
      try {
        return fn(db);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

function readDb(db: any, ctx: ParseContext, source: Source): Thread[] {
  const tables = new Set<string>(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map((r: any) => r.name));
  const threads = new Map<string, Thread>();
  const versions = new Map<string, string>();
  const v1Ids = new Set<string>(tables.has('session') ? db.prepare('SELECT id FROM session').all().map((r: any) => r.id) : []);
  const v2Ids = new Set<string>();

  // Kilo has newer tables too, but its own stats read message/part, so we do the same.
  if (tables.has('session_v2') && source === 'opencode') {
    const sessions = db.prepare('SELECT id, parent_id, fork_session_id, fork_boundary, directory, version FROM session_v2').all();
    const copiedUpTo = new Map<string, { seq: number; inclusive: boolean }>();
    for (const s of sessions) {
      v2Ids.add(s.id);
      // Copied over from 1.x: its original rows are more complete (subtasks, summaries), so read those.
      if (String(s.version).startsWith('1.') && v1Ids.has(s.id)) continue;
      threads.set(s.id, newThread(source, s.id, s.directory ?? '', s.parent_id));
      versions.set(s.id, s.version);
      // A fork starts with copies of its parent's messages. Those were paid for once, in the parent.
      if (s.fork_session_id) {
        const b = json(s.fork_boundary);
        const at = b?.messageID ? db.prepare('SELECT seq FROM session_message WHERE id = ?').get(b.messageID) : undefined;
        copiedUpTo.set(s.id, at ? { seq: at.seq, inclusive: b.type === 'through' } : { seq: Number.MAX_SAFE_INTEGER, inclusive: false });
      }
    }
    const copied = (sessionId: string, seq: number, id: string) => {
      const c = copiedUpTo.get(sessionId);
      if (!c) return false;
      if (c.seq === Number.MAX_SAFE_INTEGER) return /_\d+$/.test(id); // boundary unknown: copies are named msg_<parent>_<seq>
      return c.inclusive ? seq <= c.seq : seq < c.seq;
    };

    const seqOf = new Map<string, number>();
    const rows = db
      .prepare(`SELECT id, session_id, type, seq, time_created, data FROM session_message WHERE type IN ('assistant', 'compaction') ORDER BY session_id, seq`)
      .all();
    for (const r of rows) {
      const t = threads.get(r.session_id);
      seqOf.set(r.id, r.seq);
      if (!t || copied(r.session_id, r.seq, r.id)) continue;
      const d = json(r.data);
      const ts = n(d.time?.completed) || n(d.time?.created) || n(r.time_created);
      if (r.type === 'compaction') t.compactions.push(ts);
      if (d.tokens) addCall(t, ctx, r.id, ts, d.model?.id ?? '', toUsage(d.tokens, versions.get(r.session_id)), d.cost);
      // With part rows switched off, tool parts stay inline in the message.
      for (const p of Array.isArray(d.content) ? d.content : [])
        if (p?.type === 'tool' && (p.state?.status === 'completed' || p.state?.status === 'error'))
          addTool(t, ctx, p.id, n(p.time?.completed) || ts, String(p.name), p.state.input, v2Output(p.state));
    }
    if (tables.has('session_part')) {
      const parts = db.prepare(`SELECT message_id, session_id, call_id, time_created, data FROM session_part WHERE type = 'tool'`).all();
      for (const r of parts) {
        const t = threads.get(r.session_id);
        if (!t || copied(r.session_id, seqOf.get(r.message_id) ?? 0, r.message_id)) continue;
        const d = json(r.data);
        const s = d.state ?? {};
        if (s.status !== 'completed' && s.status !== 'error') continue;
        addTool(t, ctx, d.id ?? r.call_id, n(d.time?.completed) || n(r.time_created), String(d.name), s.input, v2Output(s));
      }
    }
  }

  if (v1Ids.size) {
    // After 2.x has copied everything over, a 1.x session missing from 2.x was deleted there.
    // Only sessions started later (by a 1.x binary still in use) are new.
    let deletedBefore = 0;
    if (tables.has('kv'))
      try {
        for (const row of db.prepare('SELECT * FROM kv').all()) {
          const vals = Object.values(row);
          if (!vals.includes('migration.v1-v2')) continue;
          const state = vals.map(json).find((v) => v && typeof v === 'object' && 'phase' in v);
          if (state?.phase === 'completed') deletedBefore = n(row.time_updated) || Number.MAX_SAFE_INTEGER;
        }
      } catch {}
    const sessions = db.prepare('SELECT id, parent_id, directory, version, time_created FROM session').all();
    for (const s of sessions) {
      if (threads.has(s.id)) continue;
      if (!v2Ids.has(s.id) && n(s.time_created) <= deletedBefore && deletedBefore > 0) continue;
      if (v2Ids.has(s.id) && !String(s.version).startsWith('1.')) continue;
      threads.set(s.id, newThread(source, s.id, s.directory ?? '', s.parent_id));
      versions.set(s.id, s.version);
    }
    // Kilo's own imports of its pre-7 tasks: no usage, and the originals are read on their own.
    for (const id of threads.keys()) if (id.startsWith('ses_migrated_')) threads.delete(id);
    const wanted = (sessionId: string) => threads.has(sessionId) && versions.has(sessionId) && !v2Only(sessionId);
    const steps = new Map<string, Step[]>();
    const parts = db
      .prepare(
        `SELECT id, message_id, session_id, time_created, data FROM part
         WHERE json_extract(data, '$.type') IN ('tool', 'compaction', 'step-finish') ORDER BY message_id, id`,
      )
      .all();
    for (const r of parts) {
      if (!wanted(r.session_id)) continue;
      const d = json(r.data);
      if (d.type === 'step-finish') {
        const forMessage = steps.get(r.message_id) ?? [];
        forMessage.push({ id: r.id, ts: n(r.time_created), data: d });
        steps.set(r.message_id, forMessage);
      } else v1Part(threads.get(r.session_id)!, ctx, d, n(r.time_created));
    }
    for (const r of db.prepare('SELECT id, session_id, time_created, data FROM message ORDER BY session_id, time_created').all())
      if (wanted(r.session_id)) v1Message(threads.get(r.session_id)!, ctx, r.id, json(r.data), versions.get(r.session_id), steps.get(r.id));
  }
  return [...threads.values()];

  // Sessions we're reading from the 2.x tables: never also from 1.x.
  function v2Only(sessionId: string) {
    return v2Ids.has(sessionId) && !(v1Ids.has(sessionId) && String(versions.get(sessionId)).startsWith('1.'));
  }
}

// ------------------------------------------------------------------ old JSON files

function readStorageSession(file: string, ctx: ParseContext, source: Source): Thread {
  const storage = join(file, '..', '..', '..');
  const s = json(readFileSync(file, 'utf8'));
  const id: string = s.id ?? basename(file, '.json');
  const t = newThread(source, id, s.directory ?? '', s.parentID);
  // Already in the database: the database copy was read (or will be) under the same key.
  if (ctx.seenSessions.has(`${source}:${id}`)) return t;
  for (const m of list(join(storage, 'message', id))) {
    if (!m.name.endsWith('.json')) continue;
    const msg = json(readFileSync(join(storage, 'message', id, m.name), 'utf8'));
    const msgId: string = msg.id ?? basename(m.name, '.json');
    const ts = n(msg.time?.completed) || n(msg.time?.created);
    const steps: Step[] = [];
    for (const p of list(join(storage, 'part', msgId))) {
      if (!p.name.endsWith('.json')) continue;
      const part = json(readFileSync(join(storage, 'part', msgId, p.name), 'utf8'));
      if (part.type === 'step-finish') steps.push({ id: part.id ?? basename(p.name, '.json'), ts, data: part });
      else v1Part(t, ctx, part, ts);
    }
    v1Message(t, ctx, msgId, msg, s.version, steps);
  }
  return t;
}

async function readDbToolFile(tool: DbTool, file: string, ctx: ParseContext): Promise<Thread[]> {
  if (file.endsWith('.json')) return [readStorageSession(file, ctx, tool.source)];
  const mod = await loadSqlite();
  if (!mod) {
    const name = tool.source === 'kilo' ? 'Kilo Code' : 'OpenCode';
    ctx.notes.add(`${name}: found its database, but reading it needs Node 22.13 or newer (you have ${process.version}).`);
    return [];
  }
  const threads = withDb(mod, file, (db) => readDb(db, ctx, tool.source));
  for (const t of threads) ctx.seenSessions.add(`${tool.source}:${t.sessionId}`);
  return threads;
}

export const readOpencodeFile = (file: string, ctx: ParseContext) => readDbToolFile(OPENCODE, file, ctx);
export const readKiloFile = (file: string, ctx: ParseContext) => readDbToolFile(KILO, file, ctx);
