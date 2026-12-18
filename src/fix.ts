import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { CHARS_PER_TOKEN } from './sources/common.js';
import { PROJECT_RULES_FILES } from './waste.js';


const MANIFESTS = ['pubspec.yaml', 'package.json', 'build.gradle', 'build.gradle.kts', 'Podfile', 'Cargo.toml', 'pyproject.toml', 'go.mod'];

/** The project itself plus sub-projects one level down (monorepos, apps in app/). */
function projectRoots(root: string): string[] {
  const roots = [root];
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return roots;
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || /^(node_modules|build|dist|Pods)$/.test(e.name)) continue;
    const dir = join(root, e.name);
    if (MANIFESTS.some((m) => existsSync(join(dir, m)))) roots.push(dir);
  }
  return roots;
}

type Check = (roots: string[]) => boolean;

const has =
  (...names: string[]): Check =>
  (roots) =>
    roots.some((r) => names.some((n) => existsSync(join(r, n))));

/** Looks for a file matching `re` anywhere in the project, skipping heavy folders. */
const anyFile =
  (re: RegExp, limit = 20_000): Check =>
  (roots) => {
    let seen = 0;
    const stack = [roots[0]];
    while (stack.length && seen < limit) {
      const dir = stack.pop()!;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        seen++;
        if (re.test(e.name)) return true;
        if (e.isDirectory() && !/^(node_modules|\.git|build|\.dart_tool|Pods|\.gradle|dist|\.next)$/.test(e.name)) stack.push(join(dir, e.name));
      }
    }
    return false;
  };

interface Rule {
  /** What it blocks, for humans. */
  label: string;
  /** gitignore-style pattern relative to the project root. */
  pattern: string;
  /** Only suggest it when the project has this. */
  when: Check;
}

const RULES: Rule[] = [
  // Flutter / Dart
  { label: 'generated Dart (*.g.dart)', pattern: '**/*.g.dart', when: anyFile(/\.g\.dart$/) },
  { label: 'generated Dart (*.freezed.dart)', pattern: '**/*.freezed.dart', when: anyFile(/\.freezed\.dart$/) },
  { label: 'generated mocks (*.mocks.dart)', pattern: '**/*.mocks.dart', when: anyFile(/\.mocks\.dart$/) },
  { label: '.dart_tool/', pattern: '**/.dart_tool/**', when: has('.dart_tool') },
  { label: 'pubspec.lock', pattern: '**/pubspec.lock', when: has('pubspec.lock') },
  // Android / iOS
  { label: 'build output (build/)', pattern: '**/build/**', when: has('build', 'android/app/build', 'app/build') },
  { label: '.gradle/', pattern: '**/.gradle/**', when: has('.gradle', 'android/.gradle') },
  { label: 'CocoaPods (Pods/)', pattern: '**/Pods/**', when: has('Pods', 'ios/Pods', 'macos/Pods') },
  { label: 'Podfile.lock', pattern: '**/Podfile.lock', when: has('Podfile.lock', 'ios/Podfile.lock', 'macos/Podfile.lock') },
  // JavaScript
  { label: 'node_modules/', pattern: '**/node_modules/**', when: has('node_modules') },
  { label: 'dist/', pattern: '**/dist/**', when: has('dist') },
  { label: '.next/', pattern: '**/.next/**', when: has('.next') },
  { label: 'coverage/', pattern: '**/coverage/**', when: has('coverage') },
  { label: 'package-lock.json', pattern: '**/package-lock.json', when: has('package-lock.json') },
  { label: 'yarn.lock', pattern: '**/yarn.lock', when: has('yarn.lock') },
  { label: 'pnpm-lock.yaml', pattern: '**/pnpm-lock.yaml', when: has('pnpm-lock.yaml') },
  { label: 'minified files', pattern: '**/*.min.js', when: anyFile(/\.min\.js$/) },
  // Python / Rust / Go
  { label: '.venv/', pattern: '**/.venv/**', when: has('.venv') },
  { label: '__pycache__/', pattern: '**/__pycache__/**', when: anyFile(/^__pycache__$/) },
  { label: 'Rust target/', pattern: '**/target/**', when: has('Cargo.toml') },
  { label: 'Cargo.lock', pattern: '**/Cargo.lock', when: has('Cargo.lock') },
  { label: 'go.sum', pattern: '**/go.sum', when: has('go.sum') },
];

export interface FixPlan {
  root: string;
  rules: Array<{ label: string; pattern: string }>;
  claude: { file: string; add: string[] };
  /** Ignore files of other agents that are set up in this project. */
  ignores: Array<{ file: string; tool: string; add: string[] }>;
  rulesFiles: Array<{ path: string; tokens: number }>;
}

/** gitignore-style files other agents read to keep files out of their context. */
const IGNORE_FILES = [
  { tool: 'Cursor', file: '.cursorignore', markers: ['.cursor'] },
  { tool: 'Gemini CLI', file: '.geminiignore', markers: ['.gemini', 'GEMINI.md'] },
  { tool: 'Cline', file: '.clineignore', markers: ['.clinerules'] },
  { tool: 'Roo Code', file: '.rooignore', markers: ['.roo', '.roomodes'] },
  { tool: 'Kilo Code', file: '.kilocodeignore', markers: ['.kilocode'] },
];

const claudeRule = (pattern: string) => `Read(./${pattern})`;
const ignoreLine = (pattern: string) => pattern.replace(/^\*\*\//, '').replace(/\/\*\*$/, '/');

export function planFix(root: string): FixPlan {
  const roots = projectRoots(root);
  const rules = RULES.filter((r) => r.when(roots)).map(({ label, pattern }) => ({ label, pattern }));

  const settingsFile = join(root, '.claude', 'settings.json');
  let existing: string[] = [];
  try {
    existing = JSON.parse(readFileSync(settingsFile, 'utf8'))?.permissions?.deny ?? [];
  } catch {}
  const claudeAdd = rules.map((r) => claudeRule(r.pattern)).filter((r) => !existing.includes(r));

  // Only for agents the project already uses: their ignore file or settings folder is there.
  const ignores: FixPlan['ignores'] = [];
  for (const t of IGNORE_FILES) {
    const file = join(root, t.file);
    if (!existsSync(file) && !t.markers.some((m) => existsSync(join(root, m)))) continue;
    const current = existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()) : [];
    ignores.push({ file, tool: t.tool, add: rules.map((r) => ignoreLine(r.pattern)).filter((l) => !current.includes(l)) });
  }

  const rulesFiles = PROJECT_RULES_FILES.map((f) => join(root, f))
    .filter((f) => existsSync(f) && statSync(f).isFile())
    .map((path) => ({ path: relative(root, path), tokens: Math.ceil(readFileSync(path, 'utf8').length / CHARS_PER_TOKEN) }));

  return { root, rules, claude: { file: settingsFile, add: claudeAdd }, ignores, rulesFiles };
}

export function applyFix(plan: FixPlan): string[] {
  const changed: string[] = [];
  if (plan.claude.add.length) {
    let settings: any = {};
    if (existsSync(plan.claude.file)) settings = JSON.parse(readFileSync(plan.claude.file, 'utf8'));
    settings.permissions ??= {};
    settings.permissions.deny = [...(settings.permissions.deny ?? []), ...plan.claude.add];
    mkdirSync(join(plan.root, '.claude'), { recursive: true });
    writeFileSync(plan.claude.file, JSON.stringify(settings, null, 2) + '\n');
    changed.push(relative(plan.root, plan.claude.file));
  }
  for (const ig of plan.ignores) {
    if (!ig.add.length) continue;
    const before = existsSync(ig.file) ? readFileSync(ig.file, 'utf8') : '';
    const sep = before && !before.endsWith('\n') ? '\n' : '';
    writeFileSync(ig.file, `${before}${sep}# added by tokdoctor\n${ig.add.join('\n')}\n`);
    changed.push(relative(plan.root, ig.file));
  }
  return changed;
}
