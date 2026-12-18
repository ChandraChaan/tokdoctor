import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { planFix } from '../dist/fix.js';
import { modelName, tokens, usd } from '../dist/format.js';
import { load } from '../dist/load.js';
import { PriceBook } from '../dist/pricing.js';
import { summarize } from '../dist/summary.js';
import { trimLog } from '../dist/trim.js';
import { commandGroup, findWaste } from '../dist/waste.js';

const fixtures = new URL('./fixtures/', import.meta.url);
const T0 = Date.parse('2026-11-02T10:00:00Z');
const at = (min) => new Date(T0 + min * 60_000).toISOString();
const ALL_TIME = { since: 0, until: Date.parse('2030-01-01'), label: 'all time' };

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
  const claudeDir = join(root, 'claude', 'projects', '-Users-dev-shop-app');
  mkdirSync(claudeDir, { recursive: true });
  writeFileSync(join(claudeDir, 's1.jsonl'), claudeLog());
  const codexDir = join(root, 'codex', 'sessions', '2026', '11', '02');
  mkdirSync(codexDir, { recursive: true });
  writeFileSync(join(codexDir, 'rollout-2026-11-02T10-00-00-c1.jsonl'), codexLog());
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
  process.env.CODEX_HOME = join(root, 'codex');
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

test('summarizes spend across tools', async () => {
  const data = await load({ range: ALL_TIME, offline: true, quiet: true });
  const s = summarize(data);
  assert.equal(s.sessions, 2);
  assert.deepEqual(s.bySource.map((b) => b.name).sort(), ['claude', 'codex']);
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
