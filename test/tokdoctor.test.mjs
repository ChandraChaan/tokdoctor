import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { planFix } from '../dist/fix.js';
import { modelName, tokens, usd } from '../dist/format.js';
import { load } from '../dist/load.js';
import { litellmPrice, normalizeModel, PriceBook } from '../dist/pricing.js';
import { summarize } from '../dist/summary.js';
import { trimLog } from '../dist/trim.js';
import { commandGroup, findWaste } from '../dist/waste.js';

const fixtures = new URL('./fixtures/', import.meta.url);
const T0 = Date.parse('2026-11-02T10:00:00Z');
const at = (min) => new Date(T0 + min * 60_000).toISOString();
const ALL_TIME = { since: 0, until: Date.parse('2030-01-01'), label: 'all time' };
// OpenCode and Kilo Code keep their sessions in SQLite, which Node can read from 22.13 on.
const sqlite = await import('node:sqlite').catch(() => null);

// ---------------------------------------------------------------- fixtures

function claudeLog() {
  const cwd = '/Users/dev/shop-app';
  const base = { sessionId: 's1', cwd, isSidechain: false };
  const usage = (o) => ({ input_tokens: 5, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...o });
  const assistant = (min, requestId, content, u) => ({
    ...base,
    type: 'assistant',
    timestamp: at(min),
    requestId,
    message: { id: 'msg_' + requestId, model: 'claude-opus-5-5', role: 'assistant', content, usage: u },
  });
  const tool = (id, name, input) => ({ type: 'tool_use', id, name, input });
  const result = (min, id, text) => ({
    ...base,
    type: 'user',
    timestamp: at(min),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] },
  });
  const lines = [
    { ...base, type: 'user', timestamp: at(0), message: { role: 'user', content: 'fix the cart total' } },
    // One response written as two lines with the same requestId: must count once.
    assistant(1, 'r1', [{ type: 'text', text: 'Looking.' }], usage({ cache_creation_input_tokens: 30_000 })),
    assistant(1, 'r1', [tool('t1', 'Read', { file_path: '/Users/dev/shop-app/lib/cart.dart' })], usage({ cache_creation_input_tokens: 30_000 })),
    result(1.1, 't1', 'x'.repeat(8000)),
    assistant(2, 'r2', [tool('t2', 'Read', { file_path: '/Users/dev/shop-app/lib/cart.dart' })], usage({ cache_read_input_tokens: 30_000, cache_creation_input_tokens: 2_100 })),
    result(2.1, 't2', 'x'.repeat(8000)),
    assistant(3, 'r3', [tool('t3', 'Bash', { command: 'cat pubspec.lock' })], usage({ cache_read_input_tokens: 32_100, cache_creation_input_tokens: 2_100 })),
    result(3.1, 't3', 'y'.repeat(4000)),
    assistant(4, 'r4', [tool('t4', 'Bash', { command: 'cd app && flutter test --reporter compact' })], usage({ cache_read_input_tokens: 34_200, cache_creation_input_tokens: 1_000 })),
    result(4.5, 't4', 'z'.repeat(40_000)),
    assistant(5, 'r5', [{ type: 'text', text: 'Found it.' }], usage({ cache_read_input_tokens: 35_200, cache_creation_input_tokens: 10_000 })),
    // Two hours later the 5-minute cache is long gone: everything is written again.
    assistant(125, 'r6', [{ type: 'text', text: 'Back.' }], usage({ cache_read_input_tokens: 0, cache_creation_input_tokens: 46_000 })),
    assistant(126, 'r7', [{ type: 'text', text: 'Done.' }], usage({ cache_read_input_tokens: 46_000, cache_creation_input_tokens: 500 })),
  ];
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

function codexLog() {
  const tokenCount = (min, total, last) => ({
    timestamp: at(min),
    type: 'event_msg',
    payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last, model_context_window: 258_400 } },
  });
  const t1 = { input_tokens: 12_000, cached_input_tokens: 0, output_tokens: 500, reasoning_output_tokens: 200, total_tokens: 12_500 };
  const l2 = { input_tokens: 30_000, cached_input_tokens: 12_000, output_tokens: 300, reasoning_output_tokens: 100, total_tokens: 30_300 };
  const t2 = { input_tokens: 42_000, cached_input_tokens: 12_000, output_tokens: 800, reasoning_output_tokens: 300, total_tokens: 42_800 };
  const lines = [
    { timestamp: at(0), type: 'session_meta', payload: { id: 'c1', cwd: '/Users/dev/payments-app', originator: 'codex_cli_rs' } },
    { timestamp: at(0), type: 'turn_context', payload: { cwd: '/Users/dev/payments-app', model: 'gpt-5-codex' } },
    tokenCount(1, t1, t1),
    tokenCount(1, t1, t1), // duplicate, must be ignored
    {
      timestamp: at(2),
      type: 'response_item',
      payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: './gradlew assembleDebug' }), call_id: 'call_1' },
    },
    {
      timestamp: at(3),
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: 'call_1', output: 'Wall time: 41 seconds\nProcess exited with code 1\nOutput:\n' + '> Task :app:x UP-TO-DATE\n'.repeat(1200) },
    },
    tokenCount(4, t2, l2),
  ];
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

function setupLogs() {
  const root = mkdtempSync(join(tmpdir(), 'tokdoctor-test-'));
  // Never read the real logs of whoever runs the tests: every default location points in here.
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.APPDATA = join(home, 'AppData', 'Roaming');
  process.env.XDG_CONFIG_HOME = join(home, '.config');
  process.env.XDG_DATA_HOME = join(home, '.local', 'share');
  const claudeDir = join(root, 'claude', 'projects', '-Users-dev-shop-app');
  mkdirSync(claudeDir, { recursive: true });
  writeFileSync(join(claudeDir, 's1.jsonl'), claudeLog());
  const codexDir = join(root, 'codex', 'sessions', '2026', '11', '02');
  mkdirSync(codexDir, { recursive: true });
  writeFileSync(join(codexDir, 'rollout-2026-11-02T10-00-00-c1.jsonl'), codexLog());
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
  process.env.CODEX_HOME = join(root, 'codex');

  // Gemini CLI: the current append-only file, plus the same session saved again by an older
  // version (one JSON document, in the old hash-named folder). It must count once.
  const geminiTmp = join(root, 'gemini', '.gemini', 'tmp');
  const geminiChats = join(geminiTmp, 'todo-api', 'chats');
  mkdirSync(geminiChats, { recursive: true });
  const geminiLog = readFileSync(new URL('gemini/session-2026-12-18T09-14-7c3e9a41.jsonl', fixtures), 'utf8');
  writeFileSync(join(geminiChats, 'session-2026-12-18T09-14-7c3e9a41.jsonl'), geminiLog);
  writeFileSync(join(geminiTmp, 'todo-api', '.project_root'), '/Users/dev/projects/todo-api');
  const legacyChats = join(geminiTmp, 'a'.repeat(64), 'chats');
  mkdirSync(legacyChats, { recursive: true });
  const latest = new Map();
  let meta;
  for (const line of geminiLog.trim().split('\n').map((l) => JSON.parse(l))) {
    if (line.kind) meta = line;
    else if (line.id) latest.set(line.id, line);
  }
  writeFileSync(join(legacyChats, 'session-2026-12-18T09-14-7c3e9a41.json'), JSON.stringify({ ...meta, messages: [...latest.values()] }, null, 2));
  process.env.GEMINI_CLI_HOME = join(root, 'gemini');

  // Qwen Code: usage on assistant records, repeated in ui_telemetry records (not to be counted).
  const qwenChats = join(root, 'qwen', 'projects', '-Users-dev-notes-app', 'chats');
  mkdirSync(qwenChats, { recursive: true });
  const q = (min, type, extra) => ({ uuid: `q${min}`, sessionId: 'q1', timestamp: at(min), type, cwd: '/Users/dev/notes-app', ...extra });
  const qwenUsage = (prompt, cached, out) => ({ promptTokenCount: prompt, cachedContentTokenCount: cached, candidatesTokenCount: out, thoughtsTokenCount: 10 });
  const qwenLines = [
    q(0, 'user', { message: { role: 'user', parts: [{ text: 'why is the build slow?' }] } }),
    q(1, 'system', { subtype: 'ui_telemetry', systemPayload: { uiEvent: { 'event.name': 'qwen-code.api_response', input_token_count: 12_000 } } }),
    q(1.1, 'assistant', {
      model: 'qwen3-coder-plus',
      usageMetadata: qwenUsage(12_000, 0, 90),
      message: { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'run_shell_command', args: { command: './gradlew build' } } }] },
    }),
    q(2, 'tool_result', { message: { role: 'user', parts: [{ functionResponse: { id: 'c1', name: 'run_shell_command', response: { output: 'w'.repeat(30_000) } } }] } }),
    q(3, 'assistant', { model: 'qwen3-coder-plus', usageMetadata: qwenUsage(19_600, 11_900, 120), message: { role: 'model', parts: [{ text: 'Done.' }] } }),
  ];
  writeFileSync(join(qwenChats, 'q1.jsonl'), qwenLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  process.env.QWEN_HOME = join(root, 'qwen');

  // Copilot CLI: a current log with a record per call, and an old one (before 1.0.94) that
  // only has the totals written at shutdown.
  const copilotState = join(root, 'copilot', 'session-state');
  const copilotLog = readFileSync(new URL('copilot/events.jsonl', fixtures), 'utf8');
  mkdirSync(join(copilotState, '5d2f8a1c-3b7e-4f60-9a84-c1e2d3f4a5b6'), { recursive: true });
  writeFileSync(join(copilotState, '5d2f8a1c-3b7e-4f60-9a84-c1e2d3f4a5b6', 'events.jsonl'), copilotLog);
  const oldLog = copilotLog
    .split('\n')
    .filter((l) => !l.includes('"session.usage_record"') && !l.includes('"session.usage_checkpoint"'))
    .join('\n')
    .replaceAll('5d2f8a1c-3b7e-4f60-9a84-c1e2d3f4a5b6', '0ld5e551-0000-4000-8000-000000000000')
    .replaceAll('toolu_01', 'toolu_old_');
  mkdirSync(join(copilotState, '0ld5e551-0000-4000-8000-000000000000'), { recursive: true });
  writeFileSync(join(copilotState, '0ld5e551-0000-4000-8000-000000000000', 'events.jsonl'), oldLog);
  process.env.COPILOT_HOME = join(root, 'copilot');

  // VS Code extension storage, where Cline 3, Roo Code and Kilo Code 5 keep their task folders.
  const userData =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : process.platform === 'win32'
        ? process.env.APPDATA
        : process.env.XDG_CONFIG_HOME;
  const globalStorage = join(userData, 'Code', 'User', 'globalStorage');
  cpSync(new URL('cline/v3/', fixtures), join(globalStorage, 'saoudrizwan.claude-dev'), { recursive: true });
  // Cline 4.
  process.env.CLINE_DIR = join(root, 'cline');
  cpSync(new URL('cline/v4/', fixtures), join(root, 'cline', 'data', 'sessions'), { recursive: true });

  // Roo Code: the same task as Roo writes it. No model per message (it's in <model> in the
  // prompt), and tokensIn includes the cached tokens.
  const clineTask = new URL('cline/v3/tasks/1797499800000/', fixtures);
  const rooTask = join(globalStorage, 'rooveterinaryinc.roo-cline', 'tasks', '019b2a6e-7c41-7d2e-9a10-5f3c2b1a0e9d');
  mkdirSync(rooTask, { recursive: true });
  const rooUi = JSON.parse(readFileSync(new URL('ui_messages.json', clineTask), 'utf8')).map(({ modelInfo, ...m }) => {
    if (m.say !== 'api_req_started') return m;
    const { request, ...info } = JSON.parse(m.text);
    return { ...m, text: JSON.stringify({ apiProtocol: 'anthropic', ...info, tokensIn: info.tokensIn + info.cacheReads + info.cacheWrites }) };
  });
  writeFileSync(join(rooTask, 'ui_messages.json'), JSON.stringify(rooUi));
  const rooApi = readFileSync(new URL('api_conversation_history.json', clineTask), 'utf8')
    .replace('/home/dev/projects/calc', '/home/dev/projects/roo-calc')
    .replaceAll('# Current Working Directory', '# Current Workspace Directory')
    .replaceAll('# Current Mode\\nACT MODE', '# Current Mode\\n<slug>code</slug>\\n<model>anthropic/claude-sonnet-4.5</model>');
  writeFileSync(join(rooTask, 'api_conversation_history.json'), rooApi);

  // OpenCode 2 and Kilo Code 7 (same tables as OpenCode 1), and an old OpenCode JSON session.
  if (sqlite) {
    const Db = sqlite.DatabaseSync ?? sqlite.Database;
    const make = (file, sql) => {
      mkdirSync(join(file, '..'), { recursive: true });
      const db = new Db(file);
      db.exec(sql);
      db.close();
    };
    make(join(home, '.local', 'share', 'opencode', 'opencode.db'), readFileSync(new URL('opencode/v2.sql', fixtures), 'utf8'));
    const kiloSql = readFileSync(new URL('opencode/v1.sql', fixtures), 'utf8')
      .replace("'1.19.6'", "'7.9.3'")
      .replaceAll('"type":"step-finish",', '"type":"step-finish","model":{"providerID":"anthropic","modelID":"claude-sonnet-4-6"},');
    make(join(home, '.local', 'share', 'kilo', 'kilo.db'), kiloSql);
  }
  const storage = join(home, '.local', 'share', 'opencode', 'storage');
  const put = (path, value) => {
    mkdirSync(join(storage, path, '..'), { recursive: true });
    writeFileSync(join(storage, path), JSON.stringify(value));
  };
  put('session/proj1/ses_json1.json', { id: 'ses_json1', directory: '/Users/dev/old-site', version: '1.1.4' });
  put('message/ses_json1/msg_j1.json', {
    id: 'msg_j1',
    role: 'assistant',
    modelID: 'claude-sonnet-4-5',
    tokens: { input: 40, output: 300, reasoning: 0, cache: { read: 9_000, write: 1_000 } },
    time: { created: Date.parse(at(0)), completed: Date.parse(at(1)) },
  });
  put('part/msg_j1/prt_j1.json', {
    type: 'tool',
    callID: 'call_j1',
    tool: 'bash',
    state: { status: 'completed', input: { command: 'npm run build' }, output: 'x'.repeat(8_000), time: { end: Date.parse(at(1)) } },
  });
  return root;
}

setupLogs();

// ---------------------------------------------------------------- tests

test('formats numbers the way people read them', () => {
  assert.equal(tokens(1_820_000_000), '1.82B');
  assert.equal(tokens(10_000_000), '10M');
  assert.equal(tokens(12_345), '12.3k');
  assert.equal(usd(1234.5), '$1,235');
  assert.equal(usd(12.345), '$12.35');
  assert.equal(modelName('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(modelName('claude-sonnet-4-5-20250929'), 'Sonnet 4.5');
  assert.equal(modelName('claude-opus-4-20250514'), 'Opus 4');
  assert.equal(modelName('claude-3-5-sonnet-20241022'), 'Sonnet 3.5');
});

test('prices Claude usage, including cache writes and fast mode', () => {
  const book = new PriceBook();
  const usage = { input: 1_000_000, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 };
  assert.equal(book.cost({ model: 'claude-opus-5-5', usage, fast: false }), 4);
  assert.equal(book.cost({ model: 'claude-opus-5-5', usage, fast: true }), 8);
  const writes = { input: 0, output: 0, cacheWrite5m: 1_000_000, cacheWrite1h: 1_000_000, cacheRead: 1_000_000 };
  assert.equal(book.cost({ model: 'claude-fable-5-2', usage: writes, fast: false }), 10 + 16 + 0.2);
  assert.equal(book.cost({ model: 'something-new', usage, fast: false }), null);
});

test('understands model names from every tool, and long-context prices', () => {
  assert.equal(normalizeModel('github_copilot/claude-opus-4.5'), 'claude-opus-4-5');
  assert.equal(normalizeModel('openrouter/anthropic/claude-sonnet-4.5'), 'claude-sonnet-4-5');
  assert.equal(normalizeModel('models/gemini-3.1-pro-preview'), 'gemini-3.1-pro-preview');
  assert.equal(normalizeModel('us.anthropic.claude-opus-5-5[1m]'), 'claude-opus-5-5');
  const book = new PriceBook();
  // Copilot writes "claude-opus-4.5": that's the $5 Opus 4.5, not the $15 Opus 4.
  const m = { input: 1_000_000, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 };
  assert.equal(book.cost({ model: 'claude-opus-4.5', usage: m, fast: false }), 5);
  // Gemini 3.1 Pro doubles its input price past 200k tokens of prompt.
  const small = { input: 100_000, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 };
  const big = { input: 300_000, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 };
  assert.equal(book.cost({ model: 'gemini-3.1-pro-preview', usage: small, fast: false }), 0.2);
  assert.equal(book.cost({ model: 'gemini-3.1-pro-preview', usage: big, fast: false }), 1.2);
  // LiteLLM entries carry their own long-context tiers.
  const p = litellmPrice({
    input_cost_per_token: 2.5e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.25e-6,
    input_cost_per_token_above_272k_tokens: 5e-6,
    output_cost_per_token_above_272k_tokens: 22.5e-6,
  });
  assert.equal(p.longContext.above, 272_000);
  assert.equal(p.longContext.price.input, 5);
  assert.equal(p.longContext.price.cacheRead, 0.5);
});

test('reads Claude Code logs and counts each request once', async () => {
  const data = await load({ range: ALL_TIME, sources: ['claude'], offline: true, quiet: true });
  assert.equal(data.threads.length, 1);
  const t = data.threads[0];
  assert.equal(t.project, 'shop-app');
  assert.equal(t.calls.length, 7);
  assert.equal(t.tools.length, 4);
  assert.equal(t.tools[0].resultTokens, 2000);
});

test('reads Codex logs: cached input split out, duplicate events ignored', async () => {
  const data = await load({ range: ALL_TIME, sources: ['codex'], offline: true, quiet: true });
  assert.equal(data.threads.length, 1);
  const t = data.threads[0];
  assert.equal(t.project, 'payments-app');
  assert.equal(t.calls.length, 2);
  assert.deepEqual(t.calls[1].usage, { input: 18_000, cacheRead: 12_000, cacheWrite5m: 0, cacheWrite1h: 0, output: 300 });
  assert.equal(t.tools[0].kind, 'command');
  assert.equal(t.tools[0].target, './gradlew assembleDebug');
  assert.ok(t.calls.every((c) => c.cost > 0), 'gpt-5-codex should be priced offline');
});

test('reads Gemini CLI sessions: each response once, cached and thinking tokens split out', async () => {
  const data = await load({ range: ALL_TIME, sources: ['gemini'], offline: true, quiet: true });
  assert.equal(data.files, 2);
  assert.equal(data.threads.length, 1, 'the old .json copy of the same session adds nothing');
  const t = data.threads[0];
  assert.equal(t.project, 'todo-api');
  assert.equal(t.calls.length, 2);
  assert.deepEqual(t.calls[0].usage, { input: 9184, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 58 + 147 });
  assert.deepEqual(t.calls[1].usage, { input: 9779 - 8164, cacheRead: 8164, cacheWrite5m: 0, cacheWrite1h: 0, output: 71 + 102 });
  assert.equal(t.calls[0].model, 'gemini-3-pro-preview');
  assert.ok(t.calls.every((c) => c.cost > 0), 'Gemini 3 Pro should be priced offline');
  assert.deepEqual(
    t.tools.map((e) => [e.kind, e.target]),
    [
      ['read', 'package.json'],
      ['command', 'npm test'],
    ],
  );
});

test('reads Qwen Code sessions without counting telemetry twice', async () => {
  const data = await load({ range: ALL_TIME, sources: ['qwen'], offline: true, quiet: true });
  assert.equal(data.threads.length, 1);
  const t = data.threads[0];
  assert.equal(t.project, 'notes-app');
  assert.equal(t.calls.length, 2);
  assert.deepEqual(t.calls[1].usage, { input: 7_700, cacheRead: 11_900, cacheWrite5m: 0, cacheWrite1h: 0, output: 130 });
  assert.equal(t.tools.length, 1);
  assert.equal(t.tools[0].target, './gradlew build');
  assert.equal(t.tools[0].resultTokens, 7_500);
});

test('reads Copilot CLI sessions: one record per call, or the shutdown totals in older logs', async () => {
  const data = await load({ range: ALL_TIME, sources: ['copilot'], offline: true, quiet: true });
  const current = data.threads.find((t) => t.sessionId.startsWith('5d2f'));
  assert.equal(current.project, 'demo-app');
  assert.equal(current.calls.length, 4, 'the checkpoints and the shutdown repeat the same calls');
  const sum = (k) => current.calls.reduce((a, c) => a + c.usage[k], 0);
  assert.deepEqual([sum('input'), sum('cacheRead'), sum('cacheWrite5m'), sum('output')], [979, 56_594, 20_518, 420]);
  assert.equal(current.calls[0].model, 'claude-sonnet-5');
  assert.deepEqual(
    current.tools.map((e) => [e.kind, e.target]),
    [
      ['read', '/home/dev/demo-app/src/config.ts'],
      ['command', 'npm test -- --silent'],
    ],
  );
  const old = data.threads.find((t) => t.sessionId.startsWith('0ld'));
  assert.equal(old.calls.length, 1);
  assert.deepEqual(old.calls[0].usage, { input: 979, cacheRead: 56_594, cacheWrite5m: 20_518, cacheWrite1h: 0, output: 420 });
});

test('reads Cline 3 task folders and Cline 4 sessions', async () => {
  const data = await load({ range: ALL_TIME, sources: ['cline'], offline: true, quiet: true });
  const v3 = data.threads.find((t) => t.sessionId === '1797499800000');
  const v4 = data.threads.find((t) => t.sessionId === '1797499800000_k3x9q');
  for (const t of [v3, v4]) {
    assert.equal(t.project, 'calc');
    assert.equal(t.calls.length, 2);
    assert.deepEqual(t.calls[1].usage, { input: 4, cacheRead: 11_850, cacheWrite5m: 1_236, cacheWrite1h: 0, output: 142 });
    assert.equal(t.calls[0].model, 'claude-sonnet-4-5');
    assert.ok(Math.abs(t.calls.reduce((a, c) => a + c.cost, 0) - 0.0575955) < 1e-6, 'priced like the tool priced it');
    assert.deepEqual(
      t.tools.map((e) => [e.kind, e.target]),
      [
        ['read', 'src/math.ts'],
        ['command', 'npm test'],
      ],
    );
  }
});

test('reads Roo Code task folders: model from the prompt, cached tokens taken out of tokensIn', async () => {
  const data = await load({ range: ALL_TIME, sources: ['roo'], offline: true, quiet: true });
  assert.equal(data.threads.length, 1);
  const t = data.threads[0];
  assert.equal(t.project, 'roo-calc');
  assert.equal(t.calls[0].model, 'anthropic/claude-sonnet-4.5');
  assert.deepEqual(t.calls[0].usage, { input: 12, cacheRead: 0, cacheWrite5m: 11_850, cacheWrite1h: 0, output: 186 });
  assert.ok(t.calls[0].cost > 0.04);
});

test('reads OpenCode: the 2.x database and old JSON sessions', async () => {
  const data = await load({ range: ALL_TIME, sources: ['opencode'], offline: true, quiet: true });
  const json = data.threads.find((t) => t.sessionId === 'ses_json1');
  assert.equal(json.project, 'old-site');
  assert.deepEqual(json.calls[0].usage, { input: 40, cacheRead: 9_000, cacheWrite5m: 1_000, cacheWrite1h: 0, output: 300 });
  assert.equal(json.tools[0].target, 'npm run build');
  assert.equal(json.tools[0].resultTokens, 2_000);
  if (!sqlite) return;
  const db = data.threads.find((t) => t.sessionId === 'ses_e5d0c3a1f2b4Kq8ZtW2mRv7XyP');
  assert.equal(db.project, 'acme-api');
  assert.equal(db.calls.length, 2);
  assert.deepEqual(db.calls[0].usage, { input: 12, cacheRead: 0, cacheWrite5m: 14_532, cacheWrite1h: 0, output: 96 + 64 });
  assert.deepEqual(
    db.tools.map((e) => [e.kind, e.target]),
    [
      ['read', 'src/index.ts'],
      ['command', 'npm test'],
    ],
  );
});

test('reads Kilo Code 7 from its database, one request per step', { skip: !sqlite && 'needs Node 22.13+' }, async () => {
  const data = await load({ range: ALL_TIME, sources: ['kilo'], offline: true, quiet: true });
  assert.equal(data.threads.length, 1);
  const t = data.threads[0];
  assert.equal(t.calls.length, 2);
  assert.deepEqual(t.calls[1].usage, { input: 9, cacheRead: 14_532, cacheWrite5m: 1_204, cacheWrite1h: 0, output: 141 });
  assert.equal(t.calls[0].usage.output, 96 + 64, 'reasoning counted once');
  assert.deepEqual(
    t.tools.map((e) => e.kind),
    ['read', 'command'],
  );
});

test('summarizes spend across tools', async () => {
  const data = await load({ range: ALL_TIME, offline: true, quiet: true });
  const s = summarize(data);
  const expected = ['claude', 'cline', 'codex', 'copilot', 'gemini', 'opencode', 'qwen', 'roo', ...(sqlite ? ['kilo'] : [])].sort();
  assert.deepEqual(s.bySource.map((b) => b.name).sort(), expected);
  assert.equal(s.sessions, sqlite ? 12 : 10);
  assert.ok(s.cost > 0);
});

test('finds the waste in a session', async () => {
  const data = await load({ range: ALL_TIME, sources: ['claude'], offline: true, quiet: true });
  const w = findWaste(data);
  const byId = Object.fromEntries(w.findings.map((f) => [f.id, f]));

  assert.equal(byId.rereads.examples[0].label, 'cart.dart');
  assert.equal(byId['generated-files'].examples[0].label, 'lock files');
  assert.equal(byId['big-outputs'].examples[0].label, 'flutter test');
  assert.equal(byId['big-outputs'].mobile, true);
  assert.equal(byId['big-outputs'].tokens, 10_000 - 1500);
  assert.match(byId['cache-rebuilds'].examples[0].label, /after a break/);
  assert.ok(w.wasteCost > 0 && w.share > 0 && w.share < 1);
  assert.ok(['A', 'B', 'C', 'D', 'F'].includes(w.grade));
});

test('groups commands by what they run', () => {
  assert.equal(commandGroup('cd app && flutter test --reporter compact'), 'flutter test');
  assert.equal(commandGroup('FOO=1 ./gradlew assembleDebug --info'), './gradlew assembleDebug');
  assert.equal(commandGroup('npm run build'), 'npm run');
  assert.equal(commandGroup('/usr/bin/xcodebuild -scheme App test'), 'xcodebuild test');
});

test('trims a failing flutter test log down to the failure', () => {
  const r = trimLog(readFileSync(new URL('flutter-test.log', fixtures), 'utf8'));
  assert.ok(r.linesOut < 20, `kept ${r.linesOut} lines`);
  assert.match(r.text, /Expected: '₹118\.00'/);
  assert.match(r.text, /cart_test\.dart:42:5/);
  assert.match(r.text, /Some tests failed\./);
  assert.doesNotMatch(r.text, /renders item 100/);
});

test('trims a failing gradle build down to the error', () => {
  const r = trimLog(readFileSync(new URL('gradle-fail.log', fixtures), 'utf8'));
  assert.ok(r.linesOut < 20, `kept ${r.linesOut} lines`);
  assert.match(r.text, /Unresolved reference: UpiIntent/);
  assert.match(r.text, /What went wrong/);
  assert.match(r.text, /BUILD FAILED/);
  assert.match(r.text, /×40 similar/);
  assert.doesNotMatch(r.text, /UP-TO-DATE$/m);
});

test('leaves short logs alone', () => {
  const log = 'Running tests\nAll tests passed!\n';
  assert.equal(trimLog(log).text, log);
});

test('fix suggests blocking generated Flutter files, including nested apps', () => {
  const root = mkdtempSync(join(tmpdir(), 'tokdoctor-fix-'));
  mkdirSync(join(root, 'app', 'lib', 'models'), { recursive: true });
  mkdirSync(join(root, 'app', 'build'), { recursive: true });
  writeFileSync(join(root, 'app', 'pubspec.yaml'), 'name: app\n');
  writeFileSync(join(root, 'app', 'pubspec.lock'), '');
  writeFileSync(join(root, 'app', 'lib', 'models', 'user.g.dart'), '');
  const plan = planFix(root);
  const patterns = plan.rules.map((r) => r.pattern);
  assert.ok(patterns.includes('**/*.g.dart'));
  assert.ok(patterns.includes('**/pubspec.lock'));
  assert.ok(patterns.includes('**/build/**'));
  assert.ok(plan.claude.add.includes('Read(./**/*.g.dart)'));
});
