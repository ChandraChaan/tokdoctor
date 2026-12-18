import { localDay } from './format.js';
import type { Dataset } from './load.js';
import { totalTokens, type Source } from './types.js';

export interface Bucket {
  name: string;
  tokens: number;
  cost: number;
  calls: number;
  sessions: number;
}

export interface Summary {
  tokens: { input: number; output: number; cacheWrite: number; cacheRead: number; total: number };
  cost: number;
  calls: number;
  sessions: number;
  activeDays: number;
  /** Rough time spent working with an agent: gaps under 5 minutes between requests. */
  activeHours: number;
  cacheHitRate: number;
  bySource: Bucket[];
  byProject: Bucket[];
  byModel: Bucket[];
  byDay: Bucket[];
  busiestDay?: Bucket;
  unpricedModels: string[];
}

const ACTIVE_GAP = 5 * 60 * 1000;

function add(map: Map<string, Bucket & { _s: Set<string> }>, name: string, tokens: number, cost: number, session: string) {
  let b = map.get(name);
  if (!b) map.set(name, (b = { name, tokens: 0, cost: 0, calls: 0, sessions: 0, _s: new Set() }));
  b.tokens += tokens;
  b.cost += cost;
  b.calls++;
  b._s.add(session);
}

function finish(map: Map<string, Bucket & { _s: Set<string> }>): Bucket[] {
  return [...map.values()]
    .map(({ _s, ...b }) => ({ ...b, sessions: _s.size }))
    .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
}

export function summarize(data: Dataset): Summary {
  const t = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0 };
  let cost = 0;
  let calls = 0;
  let activeMs = 0;
  const sessions = new Set<string>();
  const bySource = new Map();
  const byProject = new Map();
  const byModel = new Map();
  const byDay = new Map();

  for (const th of data.threads) {
    // Subagent work is billed to the session that started it.
    const session = `${th.source}:${th.sessionId || th.key}`;
    sessions.add(session);
    let prev = 0;
    for (const call of th.calls) {
      const u = call.usage;
      const tok = totalTokens(u);
      const c = call.cost ?? 0;
      t.input += u.input;
      t.output += u.output;
      t.cacheWrite += u.cacheWrite5m + u.cacheWrite1h;
      t.cacheRead += u.cacheRead;
      t.total += tok;
      cost += c;
      calls++;
      if (prev && call.ts - prev < ACTIVE_GAP) activeMs += call.ts - prev;
      prev = call.ts;
      add(bySource, th.source as Source, tok, c, session);
      add(byProject, th.project, tok, c, session);
      add(byModel, call.model, tok, c, session);
      add(byDay, localDay(call.ts), tok, c, session);
    }
  }

  const days = finish(byDay);
  const inputSide = t.input + t.cacheWrite + t.cacheRead;
  return {
    tokens: t,
    cost,
    calls,
    sessions: sessions.size,
    activeDays: days.length,
    activeHours: activeMs / 3_600_000,
    cacheHitRate: inputSide ? t.cacheRead / inputSide : 0,
    bySource: finish(bySource),
    byProject: finish(byProject),
    byModel: finish(byModel),
    byDay: days.sort((a, b) => a.name.localeCompare(b.name)),
    busiestDay: [...days].sort((a, b) => b.cost - a.cost || b.tokens - a.tokens)[0],
    unpricedModels: [...data.prices.unknown],
  };
}
