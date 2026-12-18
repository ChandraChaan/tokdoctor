/**
 * Shrinks build and test logs to what a person (or an agent) actually needs:
 * errors with a little context, failed tests, one line per repeated warning, and the
 * final summary. Everything else is replaced with "… N lines hidden …".
 */

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\r(?!\n)/g;

// Lines that matter on their own.
const IMPORTANT = [
  /\berror\b/i,
  /\bfail(ed|ure|ing)?\b/i,
  /\bexception\b/i,
  /\bfatal\b/i,
  /\bpanic(ked)?\b/i,
  /\bcrash(ed)?\b/i,
  /traceback/i,
  /what went wrong/i,
  /caused by/i,
  /\bundefined\b.*\b(name|method|getter|reference)\b/i,
  /cannot find|can't find|could not (find|resolve)|not found/i,
  /\bexpected\b.*\bactual\b|^\s*(expected|actual):/i,
  /^\s*[✗✘×]\s/,
  /\*\* (BUILD|TEST|ARCHIVE) (FAILED|INTERRUPTED) \*\*/,
  /══╡ EXCEPTION/,
  /^\s*(E|F)\s+\w+/, // pytest short errors
  /\[!\]/, // flutter doctor / pod issues
  /^e: /, // Kotlin compiler errors
];

// Summary lines worth keeping even when nothing failed.
const SUMMARY = [
  /BUILD (SUCCESSFUL|FAILED)/,
  /\*\* (BUILD|TEST|ARCHIVE) SUCCEEDED \*\*/,
  /All tests passed!|Some tests failed\./,
  /^\s*Tests?:\s+\d+/,
  /^\s*Test Suites:/,
  /^\s*\d+ (passing|failing|pending)/,
  /=+ .*\b(passed|failed)\b.* =+/,
  /test result: (ok|FAILED)/,
  /\d+ (issues?|errors?|warnings?) found/,
  /No issues found!/,
  /actionable tasks?:/,
  /Built build\/.+\.(apk|aab|app|ipa)/,
  /✓ Built /,
  /Pod installation complete/,
];

// Lines that are pure progress noise.
const NOISE = [
  /^\s*$/,
  /^> Task :\S+( UP-TO-DATE| NO-SOURCE| FROM-CACHE| SKIPPED)?$/,
  /^(Download(ing)?|Downloaded) https?:/i,
  /^\s*(CompileC|CompileSwift|SwiftCompile|SwiftEmitModule|SwiftDriver|SwiftMergeGeneratedHeaders|Ld|CodeSign|ProcessInfoPlistFile|CpResource|CopySwiftLibs|PhaseScriptExecution|MkDir|Touch|WriteAuxiliaryFile|GenerateDSYMFile|RegisterExecutionPolicyException|ProcessProductPackaging|CreateBuildDirectory|CopyPlistFile|CompileAssetCatalog|LinkStoryboards|CompileStoryboard|Validate|ExtractAppIntentsMetadata|ScanDependencies|EmitSwiftModule|CompileSwiftSources|PrecompileModule|GenerateAssetSymbols)\b/,
  /^\s{2,}(cd|export|builtin-\S+|\/Applications\/Xcode[^ ]*\.app\/\S+)\b/,
  /^\s*(Installing|Using|Fetching|Downloading|Resolving|Analyzing|Generating|Integrating|Pre-downloading) .*\(.*\)\s*$/,
  /^\d\d:\d\d \+\d+(?: ~\d+)?: /, // flutter test progress without failures (failures have " -N:")
  /^\s*(Resolving dependencies|Got dependencies!|Downloading packages|Changed \d+ dependenc)/,
  /^(npm (WARN|notice)|added \d+ packages|audited \d+ packages|found 0 vulnerabilities)/,
  /^\s*[\d.]+%\s/,
  /^\s*\[?[=#>\-. ]{10,}\]?\s*\d*%?\s*$/, // progress bars
  /^Running Gradle task|^Running pod install|^Launching lib\//,
  // Passing tests: gradle, pytest -v, cargo, jest/vitest
  /\s(PASSED|SKIPPED)(\s+\[\s*\d+%\])?$/,
  /^test .+ \.\.\. (ok|ignored)$/,
  /^\s*[✓✔√]\s/,
  /^\s*PASS\s/,
  // npm script headers, gradle daemon chatter and its "* Try:" advice
  /^> \S+@\S+ \S+/,
  /^(Starting a Gradle Daemon|Daemon will be stopped|Reusing configuration cache|Configuration cache entry|Calculating task graph|To honour the JVM settings)/,
  /^<[=-]*> \d+% /,
  /^\* Try:$/,
  /^> (Run with --(stacktrace|info|debug|scan)|Get more help at|Use '--warning-mode)/,
];

// flutter test progress: "00:41 +180 ~2 -1: name". A line matters only when the failure count goes up.
const FLUTTER_PROGRESS = /^\d\d:\d\d \+\d+(?: ~\d+)?(?: -(\d+))?: /;

export interface TrimResult {
  text: string;
  linesIn: number;
  linesOut: number;
  tokensIn: number;
  tokensOut: number;
}

const approxTokens = (s: string) => Math.ceil(s.length / 4);

function normalizeWarning(line: string): string {
  return line
    .replace(/[\w./\\-]+\.(dart|kt|java|swift|m|mm|ts|tsx|js|py|rs|go|gradle|kts):\d+(:\d+)?/g, '<file>')
    .replace(/\d+/g, '#')
    .trim();
}

export interface TrimOptions {
  /** Lines of context kept after an error. */
  context?: number;
  /** Lines always kept from the end. */
  tail?: number;
  /** Logs shorter than this are returned untouched. */
  minLines?: number;
  /** Upper bound on what we print, even when everything looks important. */
  maxLines?: number;
}

export function trimLog(raw: string, opts: TrimOptions = {}): TrimResult {
  const context = opts.context ?? 6;
  const tail = opts.tail ?? 12;
  const minLines = opts.minLines ?? 40;
  const maxLines = opts.maxLines ?? 160;
  const clean = raw.replace(ANSI, '');
  const lines = clean.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  const tokensIn = approxTokens(raw);
  if (lines.length <= minLines) {
    return { text: clean, linesIn: lines.length, linesOut: lines.length, tokensIn, tokensOut: approxTokens(clean) };
  }

  const keep = new Uint8Array(lines.length);
  const warnings = new Map<string, { first: number; count: number }>();

  let failures = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const progress = FLUTTER_PROGRESS.exec(line);
    if (progress) {
      const n = Number(progress[1] ?? 0);
      if (n > failures || /\[E\]\s*$/.test(line)) {
        failures = Math.max(failures, n);
        keep[i] = 1;
      } else if (SUMMARY.some((r) => r.test(line))) keep[i] = 1;
      continue;
    }
    const isWarning = (/\bwarn(ing)?\b/i.test(line) || /^w: /.test(line)) && !/\berror\b/i.test(line);
    if (isWarning) {
      const key = normalizeWarning(line);
      const w = warnings.get(key);
      if (w) w.count++;
      else {
        warnings.set(key, { first: i, count: 1 });
        keep[i] = 1;
      }
      continue;
    }
    if (IMPORTANT.some((r) => r.test(line))) {
      keep[i] = 1;
      // Keep what follows an error: stack frames, the failing expectation, file:line.
      for (let j = i + 1, n = 0; j < lines.length && n < context; j++) {
        if ((NOISE.some((r) => r.test(lines[j])) || FLUTTER_PROGRESS.test(lines[j])) && !/^\s+(at |#\d+)/.test(lines[j])) continue;
        keep[j] = 1;
        n++;
      }
      // And one line before, which often names the file or test.
      if (i > 0 && !NOISE.some((r) => r.test(lines[i - 1]))) keep[i - 1] = 1;
      continue;
    }
    if (SUMMARY.some((r) => r.test(line))) keep[i] = 1;
  }
  // The end of a log is usually the verdict. Keep the last few lines that aren't noise.
  for (let i = lines.length - 1, n = 0; i >= 0 && n < tail; i--) {
    if (NOISE.some((r) => r.test(lines[i])) || FLUTTER_PROGRESS.test(lines[i])) continue;
    keep[i] = 1;
    n++;
  }

  const out: string[] = [];
  let hidden = 0;
  const flush = () => {
    if (hidden) out.push(`… ${hidden} line${hidden === 1 ? '' : 's'} hidden …`);
    hidden = 0;
  };
  const firstWarning = new Map<number, number>();
  for (const w of warnings.values()) if (w.count > 1) firstWarning.set(w.first, w.count);

  for (let i = 0; i < lines.length; i++) {
    if (!keep[i]) {
      if (/\S/.test(lines[i])) hidden++;
      continue;
    }
    flush();
    const repeats = firstWarning.get(i);
    out.push(repeats ? `${lines[i]}  (×${repeats} similar)` : lines[i]);
  }
  flush();

  // Three or more identical lines in a row become one.
  const collapsed: string[] = [];
  for (let i = 0; i < out.length; ) {
    let j = i + 1;
    while (j < out.length && out[j] === out[i]) j++;
    if (j - i >= 3) collapsed.push(`${out[i]}  [×${j - i}]`);
    else collapsed.push(...out.slice(i, j));
    i = j;
  }

  // If even the important part is huge (hundreds of errors), keep the start and the end.
  let final = collapsed;
  if (final.length > maxLines) {
    const head = Math.floor(maxLines * 0.7);
    const tailN = maxLines - head - 1;
    final = [...final.slice(0, head), `… ${final.length - head - tailN} more lines hidden (see full log) …`, ...final.slice(-tailN)];
  }

  const text = final.join('\n');
  return { text, linesIn: lines.length, linesOut: final.length, tokensIn, tokensOut: approxTokens(text) };
}
