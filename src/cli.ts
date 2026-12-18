#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { applyFix, planFix } from './fix.js';
import { c, int, localDay, prettyDay, tokens } from './format.js';
import { load } from './load.js';
import { summarize } from './summary.js';
import { trimLog } from './trim.js';
import { SOURCES, type Range, type Source } from './types.js';
import * as views from './views.js';
import { findWaste } from './waste.js';
import { wrappedHtml, wrappedSvg } from './wrapped.js';

const VERSION: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const REPO = 'github.com/ChandraChaan/tokdoctor';
const DAY = 86_400_000;

const HELP = `${c.bold('tokdoctor')} ${c.gray('v' + VERSION)}  see where your AI coding tokens go, and stop wasting them

${c.bold('Usage')}
  npx tokdoctor [command] [options]

${c.bold('Commands')}
  ${c.cyan('(none)')}       overview: spend, top projects, biggest waste
  ${c.cyan('report')}       spend by day, project, model and tool
  ${c.cyan('waste')}        every waste finding, with the fix for each
  ${c.cyan('fix')}          block generated and vendored files for the agent in this project
  ${c.cyan('run -- <cmd>')} run a command and print a trimmed log (keeps errors + summary, same exit code)
  ${c.cyan('trim')}         trim a log from stdin, e.g. ${c.gray('flutter test 2>&1 | tokdoctor trim')}
  ${c.cyan('wrapped')}      make a shareable card of your month (SVG + HTML with PNG download)

${c.bold('Options')}
  --days <n>        look back n days (default 30)
  --since <date>    start date, YYYY-MM-DD
  --month <yyyy-mm> one calendar month
  --source <names>  only these tools, comma-separated: claude, codex, gemini, qwen,
                    copilot, opencode, cline, roo, kilo
  --project <name>  only this project (folder name)
  --json            machine-readable output
  --offline         never fetch the public price list
  --show-projects   wrapped: include your top project name on the card
  --open            wrapped: open the card in your browser
  --yes             fix: apply without asking
  --no-color        plain output

Everything runs on your machine. Logs are read, never uploaded.
Made by Chandra Obula Reddy · ${REPO}
`;

interface Args {
  cmd: string;
  flags: Record<string, string | boolean>;
  rest: string[];
}

const VALUE_FLAGS = new Set(['days', 'since', 'until', 'month', 'source', 'project', 'out', 'dir']);

function parseArgs(argv: string[]): Args {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  let rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      rest = argv.slice(i + 1);
      break;
    }
    if (a === '-h') flags.help = true;
    else if (a === '-v') flags.version = true;
    else if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (eq > 0) flags[key] = a.slice(eq + 1);
      else if (VALUE_FLAGS.has(key)) flags[key] = argv[++i] ?? '';
      else flags[key] = true;
    } else positional.push(a);
  }
  const cmd = positional.shift() ?? '';
  // "tokdoctor run flutter test" works too, without the "--".
  if (cmd === 'run' && !rest.length) rest = positional;
  return { cmd, flags, rest };
}

function fail(msg: string): never {
  process.stderr.write(`${c.red('tokdoctor:')} ${msg}\n`);
  process.exit(2);
}

function parseDay(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) fail(`expected a date like 2026-12-01, got "${s}"`);
  return new Date(+m[1], +m[2] - 1, +m[3]).getTime();
}

function rangeFrom(flags: Args['flags']): Range {
  const now = Date.now();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (typeof flags.month === 'string') {
    const m = /^(\d{4})-(\d{2})$/.exec(flags.month);
    if (!m) fail(`expected --month like 2026-12, got "${flags.month}"`);
    const since = new Date(+m[1], +m[2] - 1, 1).getTime();
    const until = Math.min(new Date(+m[1], +m[2], 1).getTime() - 1, now);
    const label = new Date(since).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    return { since, until, label };
  }
  const until = typeof flags.until === 'string' ? parseDay(flags.until) + DAY - 1 : now;
  if (typeof flags.since === 'string') {
    const since = parseDay(flags.since);
    return { since, until, label: `since ${prettyDay(flags.since)}` };
  }
  const days = flags.days === undefined ? 30 : Number(flags.days);
  if (!Number.isFinite(days) || days < 1) fail('--days must be a positive number');
  return { since: today.getTime() - (days - 1) * DAY, until, label: days === 1 ? 'today' : `last ${days} days` };
}

function sourcesFrom(flags: Args['flags']): Source[] | undefined {
  if (typeof flags.source !== 'string') return undefined;
  const list = flags.source.split(',').map((s) => s.trim().toLowerCase());
  for (const s of list) if (!SOURCES.includes(s as Source)) fail(`unknown --source "${s}" (use ${SOURCES.join(', ')})`);
  return list as Source[];
}

async function analyze(args: Args) {
  const range = rangeFrom(args.flags);
  const data = await load({
    range,
    sources: sourcesFrom(args.flags),
    project: typeof args.flags.project === 'string' ? args.flags.project : undefined,
    offline: Boolean(args.flags.offline),
    quiet: Boolean(args.flags.json),
  });
  if (!args.flags.json) for (const note of data.notes) process.stderr.write(`tokdoctor: ${note}\n`);
  const summary = summarize(data);
  const waste = findWaste(data);
  return { data, summary, waste };
}

function saveFullLog(raw: string): string {
  const dir = join(tmpdir(), 'tokdoctor');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
  writeFileSync(file, raw);
  return file;
}

function printTrimmed(raw: string) {
  const r = trimLog(raw);
  process.stdout.write(r.text.endsWith('\n') || !r.text ? r.text : r.text + '\n');
  if (r.linesOut < r.linesIn) {
    const file = saveFullLog(raw);
    process.stdout.write(
      `[tokdoctor] ${int(r.linesIn)} lines → ${int(r.linesOut)} (≈${tokens(r.tokensIn)} → ${tokens(r.tokensOut)} tokens). Full log: ${file}\n`,
    );
  }
}

async function run(rest: string[]): Promise<number> {
  if (!rest.length) fail('usage: tokdoctor run -- <command> [args...]');
  const quote = (s: string) => (/^[\w./:=@%+-]+$/.test(s) ? s : `"${s.replace(/(["\\$`])/g, '\\$1')}"`);
  const useShell = rest.length === 1 || process.platform === 'win32';
  const child = useShell
    ? spawn(rest.length === 1 ? rest[0] : rest.map(quote).join(' '), { shell: true, stdio: ['inherit', 'pipe', 'pipe'] })
    : spawn(rest[0], rest.slice(1), { stdio: ['inherit', 'pipe', 'pipe'] });
  const chunks: Buffer[] = [];
  child.stdout?.on('data', (b: Buffer) => chunks.push(b));
  child.stderr?.on('data', (b: Buffer) => chunks.push(b));
  const code = await new Promise<number>((done) => {
    child.on('error', (err) => {
      chunks.push(Buffer.from(`tokdoctor: could not start "${rest[0]}": ${err.message}\n`));
      done(127);
    });
    child.on('close', (code, signal) => done(code ?? (signal ? 1 : 0)));
  });
  printTrimmed(Buffer.concat(chunks).toString('utf8'));
  return code;
}

async function trimStdin(): Promise<number> {
  if (process.stdin.isTTY) fail('pipe a log into it, e.g.  flutter test 2>&1 | tokdoctor trim');
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  printTrimmed(Buffer.concat(chunks).toString('utf8'));
  return 0;
}

async function fix(args: Args): Promise<number> {
  const root = resolve(typeof args.flags.dir === 'string' ? args.flags.dir : process.cwd());
  const plan = planFix(root);
  const out: string[] = [`${c.bold('tokdoctor fix')}  ${c.gray(root)}`, ''];
  const nothing = !plan.claude.add.length && !plan.ignores.some((i) => i.add.length);

  if (!plan.rules.length) out.push('  No generated or vendored folders found here.');
  else if (nothing) out.push(c.green('  Already done: the agent is blocked from generated and vendored files here.'));
  else {
    out.push(`  Block these from being read by the agent:`);
    for (const r of plan.rules) out.push(`    ${c.gray('-')} ${r.label}  ${c.gray(r.pattern)}`);
    out.push('');
    if (plan.claude.add.length) out.push(`  ${c.cyan('.claude/settings.json')}  add ${plan.claude.add.length} deny rule${plan.claude.add.length > 1 ? 's' : ''} ${c.gray('(Claude Code)')}`);
    for (const ig of plan.ignores)
      if (ig.add.length) out.push(`  ${c.cyan(relative(root, ig.file).padEnd(21))}  add ${ig.add.length} line${ig.add.length > 1 ? 's' : ''} ${c.gray(`(${ig.tool})`)}`);
  }
  if (plan.rulesFiles.length) {
    out.push('', '  Instruction files loaded into every session:');
    for (const f of plan.rulesFiles) {
      const warn = f.tokens > 2500 ? c.yellow('  long: consider trimming') : '';
      out.push(`    ${f.path}  ${c.gray(`${tokens(f.tokens)} tokens`)}${warn}`);
    }
  }
  console.log(out.join('\n'));
  if (nothing) return 0;

  let yes = Boolean(args.flags.yes);
  if (!yes && process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    yes = /^y(es)?$/i.test((await rl.question('\n  Apply? [y/N] ')).trim());
    rl.close();
  }
  if (!yes) {
    console.log(c.gray(`\n  Nothing changed.${process.stdin.isTTY ? '' : ' Run with --yes to apply.'}`));
    return 0;
  }
  const changed = applyFix(plan);
  console.log(`\n  ${c.green('Done.')} Updated ${changed.join(' and ')}. Commit them so your team gets the same savings.`);
  return 0;
}

async function wrapped(args: Args): Promise<number> {
  if (!args.flags.days && !args.flags.since && !args.flags.month) args.flags.days = '30';
  const { data, summary, waste } = await analyze(args);
  if (!summary.calls) {
    console.log(views.empty(data));
    return 1;
  }
  const period = args.flags.month ? data.range.label : `${prettyDay(localDay(data.range.since))} – ${prettyDay(localDay(data.range.until))}`;
  const svg = wrappedSvg({ period, summary, waste, showProjects: Boolean(args.flags['show-projects']) });
  const dir = resolve(typeof args.flags.out === 'string' ? args.flags.out : process.cwd());
  mkdirSync(dir, { recursive: true });
  const svgFile = join(dir, 'tokdoctor-wrapped.svg');
  const htmlFile = join(dir, 'tokdoctor-wrapped.html');
  writeFileSync(svgFile, svg);
  writeFileSync(htmlFile, wrappedHtml(svg, `My AI coding · ${period}`));
  console.log(`${c.bold('tokdoctor wrapped')}  ${c.gray(period)}\n`);
  console.log(`  ${c.green('Saved')} ${svgFile}`);
  console.log(`  ${c.green('Saved')} ${htmlFile}  ${c.gray('(open it for a PNG download)')}`);
  console.log(c.gray(`\n  Share it with #tokdoctor. If it helped, a star on ${REPO} helps others find it.`));
  if (args.flags.open) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
    spawn(opener, [htmlFile], { stdio: 'ignore', detached: true, shell: process.platform === 'win32' }).unref();
  }
  return 0;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags.version) {
    console.log(VERSION);
    return 0;
  }
  if (args.flags.help || args.cmd === 'help') {
    console.log(HELP);
    return 0;
  }
  switch (args.cmd) {
    case 'run':
      return run(args.rest);
    case 'trim':
      return trimStdin();
    case 'fix':
      return fix(args);
    case 'wrapped':
      return wrapped(args);
    case '':
    case 'report':
    case 'waste': {
      const { data, summary, waste } = await analyze(args);
      if (args.flags.json) {
        console.log(JSON.stringify({ range: data.range, summary, waste }, null, 2));
        return 0;
      }
      const view = args.cmd === 'report' ? views.report : args.cmd === 'waste' ? views.waste : views.overview;
      console.log(view(data, summary, waste));
      return 0;
    }
    default:
      fail(`unknown command "${args.cmd}". Try tokdoctor --help`);
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`${c.red('tokdoctor:')} ${err?.stack ?? err}\n`);
    process.exitCode = 1;
  },
);
