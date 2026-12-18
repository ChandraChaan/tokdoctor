import { bar, c, int, modelName, pct, prettyDay, shorten, table, tokens, usd } from './format.js';
import type { Dataset } from './load.js';
import type { Summary } from './summary.js';
import { SOURCE_LABEL, type Source } from './types.js';
import type { Finding, WasteReport } from './waste.js';

const GRADE_PAINT: Record<string, (s: string) => string> = {
  A: c.green,
  B: c.green,
  C: c.yellow,
  D: c.yellow,
  F: c.red,
};

const indent = (s: string, n = 2) =>
  s
    .split('\n')
    .map((l) => ' '.repeat(n) + l)
    .join('\n');

export function header(data: Dataset, s: Summary): string {
  const sources = s.bySource.map((b) => SOURCE_LABEL[b.name as Source] ?? b.name).join(' + ') || 'no logs found';
  return `${c.bold('tokdoctor')}  ${c.gray('·')}  ${data.range.label}  ${c.gray('·')}  ${sources}`;
}

function headline(s: Summary): string {
  const hours = s.activeHours >= 1 ? `~${Math.round(s.activeHours)} h` : `~${Math.round(s.activeHours * 60)} min`;
  return [
    `${c.bold(usd(s.cost))} ${c.gray('API-equivalent')}`,
    `${c.bold(tokens(s.tokens.total))} ${c.gray('tokens')}`,
    `${c.bold(String(s.sessions))} ${c.gray('sessions')}`,
    `${c.bold(String(s.activeDays))} ${c.gray('active days')}`,
    `${c.bold(hours)} ${c.gray('with an agent')}`,
  ].join('   ');
}

function bucketRows(buckets: Summary['byProject'], total: number, limit: number, name = (n: string) => n) {
  const top = buckets.slice(0, limit);
  const max = top[0]?.cost || top[0]?.tokens || 1;
  const rows = top.map((b) => [
    shorten(name(b.name), 26),
    bar(total ? b.cost : b.tokens, max, 18),
    c.bold(usd(b.cost)),
    c.gray(tokens(b.tokens)),
    c.gray(pct(b.cost, total)),
  ]);
  if (buckets.length > limit) {
    const rest = buckets.slice(limit);
    const cost = rest.reduce((a, b) => a + b.cost, 0);
    rows.push([c.gray(`${rest.length} more`), '', c.gray(usd(cost)), c.gray(tokens(rest.reduce((a, b) => a + b.tokens, 0))), c.gray(pct(cost, total))]);
  }
  return table(rows, 'llrrr');
}

function examplesLine(f: Finding, n = 3): string {
  return f.examples
    .slice(0, n)
    .map((e) => `${e.label}${e.count > 1 ? c.gray(` ×${e.count}`) : ''}`)
    .join(c.gray(', '));
}

function wasteLine(w: WasteReport): string {
  const paint = GRADE_PAINT[w.grade] ?? c.bold;
  if (!w.totalCost) return `${c.bold('Waste')}  nothing to measure yet`;
  return `${c.bold('Waste')}  about ${c.bold(usd(w.wasteCost))} of ${usd(w.totalCost)} ${c.gray(`(${pct(w.wasteCost, w.totalCost)})`)}   grade ${paint(c.bold(w.grade))}`;
}

const FOOTNOTE = c.gray(
  'API-equivalent = what this usage would cost at API list prices. On a Pro, Max or ChatGPT plan you pay a flat fee; this shows what your limits went on.',
);

export function overview(data: Dataset, s: Summary, w: WasteReport): string {
  if (!s.calls) return empty(data);
  const out: string[] = [header(data, s), '', indent(headline(s)), ''];
  out.push(indent(c.bold('Where it went')));
  out.push(indent(bucketRows(s.byProject, s.cost, 5), 4), '');
  out.push(indent(wasteLine(w)));
  const counted = w.findings.filter((f) => f.counted && f.cost >= 0.01);
  if (counted.length) {
    const rows = counted.map((f) => [c.bold(usd(f.cost)), f.title, examplesLine(f)]);
    out.push(indent(table(rows, 'rll'), 4));
  } else out.push(indent(c.green('Nothing obvious. Nice.'), 4));
  out.push('', indent(c.bold('Next')));
  out.push(
    indent(
      table(
        [
          [c.cyan('tokdoctor waste'), 'every finding, with how to fix it'],
          [c.cyan('tokdoctor fix'), 'block generated files for the agent in this project'],
          [c.cyan('tokdoctor report'), 'spend by day, project and model'],
          [c.cyan('tokdoctor wrapped'), 'make a card to share'],
        ],
        'll',
        3,
      ),
      4,
    ),
  );
  out.push('', indent(FOOTNOTE));
  return out.join('\n');
}

export function report(data: Dataset, s: Summary, _w?: WasteReport): string {
  if (!s.calls) return empty(data);
  const out: string[] = [header(data, s), '', indent(headline(s)), ''];

  out.push(indent(c.bold('By day')));
  const days = s.byDay.slice(-31);
  const maxDay = Math.max(...days.map((d) => d.cost || d.tokens), 1);
  out.push(
    indent(
      table(
        days.map((d) => [prettyDay(d.name), bar(s.cost ? d.cost : d.tokens, maxDay, 24), c.bold(usd(d.cost)), c.gray(tokens(d.tokens))]),
        'llrr',
      ),
      4,
    ),
    '',
  );

  out.push(indent(c.bold('By project')));
  out.push(indent(bucketRows(s.byProject, s.cost, 10), 4), '');
  out.push(indent(c.bold('By model')));
  out.push(indent(bucketRows(s.byModel, s.cost, 8, modelName), 4), '');
  if (s.bySource.length > 1) {
    out.push(indent(c.bold('By tool')));
    out.push(indent(bucketRows(s.bySource, s.cost, 5, (n) => SOURCE_LABEL[n as Source] ?? n), 4), '');
  }

  const t = s.tokens;
  out.push(indent(c.bold('Tokens')));
  out.push(
    indent(
      table(
        [
          ['cache reads', tokens(t.cacheRead), c.gray('cheap: the agent re-reading the conversation')],
          ['cache writes', tokens(t.cacheWrite), c.gray('new context stored for reuse')],
          ['uncached input', tokens(t.input), ''],
          ['output', tokens(t.output), c.gray('what the model wrote, thinking included')],
        ],
        'lrl',
      ),
      4,
    ),
  );
  out.push(indent(`cache hit rate ${c.bold(pct(t.cacheRead, t.input + t.cacheRead + t.cacheWrite))}`, 4));
  if (s.unpricedModels.length)
    out.push('', indent(c.yellow(`No price known for: ${s.unpricedModels.join(', ')}. Their tokens are counted, cost is not.`)));
  out.push('', indent(FOOTNOTE));
  return out.join('\n');
}

export function waste(data: Dataset, s: Summary, w: WasteReport): string {
  if (!s.calls) return empty(data);
  const out: string[] = [header(data, s), '', indent(wasteLine(w))];
  out.push(indent(c.gray('Counted: avoidable spend. Info: worth knowing, not always avoidable. Costs include carrying the extra context through the rest of the session.')), '');

  w.findings.forEach((f, i) => {
    const tag = f.counted ? '' : c.gray(' (info)');
    out.push(indent(`${c.bold(`${i + 1}. ${f.title}`)}${tag}   ${c.bold(usd(f.cost))}  ${c.gray(`${tokens(f.tokens)} tokens`)}`));
    out.push(indent(c.gray(f.what), 5));
    const rows = f.examples.slice(0, 6).map((e) => [shorten(e.label, 44), c.gray(f.unit ? `${int(e.count)} ${f.unit}` : `×${int(e.count)}`), tokens(e.tokens), c.bold(usd(e.cost))]);
    out.push(indent(table(rows, 'lrrr'), 5));
    out.push(indent(`${c.green('Fix:')} ${f.fix}`, 5), '');
  });

  if (w.startup) {
    out.push(indent(c.bold('Before you type anything')));
    out.push(
      indent(
        `A new session starts with about ${c.bold(tokens(w.startup.median))} tokens already loaded (median of ${w.startup.sessions}): system prompt, tool definitions, MCP servers, and your instruction files.`,
        5,
      ),
    );
    if (w.rulesFiles.length) {
      out.push(indent(table(w.rulesFiles.slice(0, 8).map((r) => [shorten(r.path.replace(process.env.HOME ?? '~', '~'), 70), `${tokens(r.tokens)} tokens`]), 'lr'), 5));
      const heavy = w.rulesFiles.filter((r) => r.tokens > 2500);
      if (heavy.length)
        out.push(indent(`${c.green('Fix:')} keep instruction files short. Move details the agent rarely needs into separate docs it opens on demand.`, 5));
    }
    out.push(indent(`${c.green('Fix:')} disconnect MCP servers you don't use in this project. Each one adds its tool list to every session.`, 5));
  }
  return out.join('\n');
}

export function empty(data: Dataset): string {
  return [
    `${c.bold('tokdoctor')}  ${c.gray('·')}  ${data.range.label}`,
    '',
    `  No usage found${data.files ? ` in ${data.files} log files` : ''}.`,
    '',
    c.gray('  Looked for Claude Code, Codex, Gemini CLI, Qwen Code, Copilot CLI, OpenCode, Cline, Roo Code'),
    c.gray('  and Kilo Code logs in their usual folders (README: "Supported tools"). Try --days 90 for a longer window.'),
  ].join('\n');
}
