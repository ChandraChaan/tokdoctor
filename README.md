# tokdoctor

**See where your AI coding tokens go, and stop wasting them.**

[![npm](https://img.shields.io/npm/v/tokdoctor)](https://www.npmjs.com/package/tokdoctor)
[![CI](https://github.com/ChandraChaan/tokdoctor/actions/workflows/ci.yml/badge.svg)](https://github.com/ChandraChaan/tokdoctor/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

```bash
npx tokdoctor
```

I build Flutter apps with AI coding agents every day. Usage tools tell you *how much* you used. I wanted to know *where it went*, and what to change so my plan lasts longer.

tokdoctor reads the logs your coding agent already keeps on your machine and answers three questions:

1. **Where did my tokens go?** By project, day, model and tool.
2. **What was wasted?** Huge build logs, a cache rebuilt after a coffee break, generated files the agent didn't need to read, the same file read twice.
3. **What do I change?** One fix per finding, and `tokdoctor fix` applies the easy ones for you.

No account, no API key, no upload. It runs locally in a second or two.

Works with **Claude Code, Codex, Gemini CLI, Qwen Code, GitHub Copilot CLI, OpenCode, Cline, Roo Code and Kilo Code**, all in one report.

```
tokdoctor  ·  last 30 days  ·  Claude Code

  $831 API-equivalent   1.9B tokens   31 sessions   7 active days   ~40 h with an agent

  Where it went
    (no project folder)  ██████████████████   $412  957M  50%
    side-project         ██████████░░░░░░░░   $220  653M  26%
    my-flutter-app       ████████░░░░░░░░░░   $191  288M  23%
    habit-app            █░░░░░░░░░░░░░░░░░  $8.48  5.4M   1%

  Waste  about $57.51 of $831 (7%)   grade B
    $50.80  Prompt cache rebuilt               after a break over 1 hour ×25, after switching model ×3
     $6.52  Huge tool outputs                  Read (large files) ×22, cat ×12
     $0.15  Generated and vendored files read  build output (build/, dist/, out/) ×4
     $0.05  Same file read again, unchanged    fontprobe.png, grid.jpg, sgrid.jpg
```

That's my own usage (project names changed). The biggest leak surprised me: going back to a session after a break of more than an hour re-sent the whole conversation at full price. 25 times in one week.

## What it looks for

| Finding | What happened | The fix |
|---|---|---|
| **Huge tool outputs** | A `flutter test`, `./gradlew` or `npm install` dumped thousands of lines into the context. They ride along in every reply after that. | `tokdoctor run -- <command>` keeps the errors and the summary and drops the rest. |
| **Prompt cache rebuilt** | The cache lasts 5 minutes (1 hour on some setups). Resume after a break, or switch models, and everything is sent again at full price. | New task, new session. `/compact` before you step away. |
| **Generated files read** | `*.g.dart`, `*.freezed.dart`, `build/`, `Pods/`, `node_modules/`, lock files. | `tokdoctor fix` blocks them for the agent. |
| **Same file read again** | The same lines of an unchanged file, read twice. | Usually a sign the session is too long. |
| **Screenshots** *(info)* | ~1.5k tokens each, and they stay in the context. | Read page text first, screenshot only for layout. |
| **Long conversations** *(info)* | Past 150k tokens, every reply re-reads everything. | `/clear` between unrelated tasks. |
| **Startup size** *(info)* | Tokens loaded before you type: system prompt, tools, MCP servers, CLAUDE.md. | Disconnect MCP servers you don't use. Keep instruction files short. |

Costs include *carrying* the extra context: a 10k-token log isn't paid once, it's re-read (cheaply, from cache) by every later reply until the session ends or compacts. tokdoctor counts that.

## Commands

```bash
npx tokdoctor                    # overview: spend, top projects, biggest waste
npx tokdoctor report             # by day, project, model, tool
npx tokdoctor waste              # every finding with its fix
npx tokdoctor fix                # block generated files for the agent in this project
npx tokdoctor run -- flutter test
npx tokdoctor wrapped            # a card to share
```

Options: `--days 7`, `--since 2026-12-01`, `--month 2026-11`, `--source claude,gemini` (any of `claude codex gemini qwen copilot opencode cline roo kilo`), `--project my-app`, `--json`, `--offline`.

### `run`: smaller build and test logs

```bash
tokdoctor run -- flutter test
tokdoctor run -- ./gradlew assembleDebug
tokdoctor run -- xcodebuild -scheme Runner test
flutter analyze 2>&1 | tokdoctor trim
```

It runs the command, then prints only what matters: errors with a few lines of context, failing tests, one line per repeated warning, and the final summary. The exit code is the same as the command's. The full log is saved to a temp file, and its path is printed, in case anyone needs it.

On the sample logs in [`test/fixtures`](test/fixtures), a failing `flutter test` run goes from 254 lines to 14, and a Gradle compile error from 355 lines to 16. Flutter, Gradle, Xcode and CocoaPods are first-class here because that's what I work with every day. Generic rules cover npm, cargo, pytest, jest and go.

To make your agent use it, add this to `CLAUDE.md` or `AGENTS.md`:

```markdown
## Builds and tests
Run builds, tests and installs through tokdoctor so long logs don't fill the context:
`tokdoctor run -- flutter test` (or `npx -y tokdoctor run -- <command>`)
```

### `fix`: stop reading generated files

Run it in a project folder. It detects the stack (it handles monorepos and apps in a subfolder too) and adds read-deny rules to `.claude/settings.json`, plus `.cursorignore` if you use Cursor. It shows you the change and asks before writing anything.

```
tokdoctor fix  ~/Apps/my-flutter-app

  Block these from being read by the agent:
    - generated Dart (*.g.dart)  **/*.g.dart
    - .dart_tool/  **/.dart_tool/**
    - pubspec.lock  **/pubspec.lock
    - build output (build/)  **/build/**

  .claude/settings.json  add 4 deny rules (Claude Code)

  Apply? [y/N]
```

Commit the file and your whole team gets the same savings.

### `wrapped`: your month in one card

```bash
npx tokdoctor wrapped --open
```

![tokdoctor wrapped card](docs/wrapped-example.svg)

It writes an SVG and an HTML page with a PNG download button, sized for LinkedIn and X. Project names stay off the card unless you pass `--show-projects`.

## Supported tools

| Tool | Where tokdoctor looks | Status |
|---|---|---|
| Claude Code (CLI, desktop, IDE) | `~/.claude/projects`, `~/.config/claude/projects` | ✅ usage, cost, waste |
| OpenAI Codex CLI | `~/.codex/sessions` | ✅ usage, cost, waste |
| Gemini CLI | `~/.gemini/tmp/*/chats` | ✅ usage, cost, waste |
| Qwen Code | `~/.qwen/projects/*/chats` | ✅ usage, cost, waste |
| GitHub Copilot CLI | `~/.copilot/session-state` | ✅ per request from 1.0.94, session totals before that |
| OpenCode | `~/.local/share/opencode/opencode.db` (1.x and 2.x), old `storage/` files | ✅ the database needs Node 22.13+ |
| Cline | `~/.cline/data/sessions` (Cline 4), VS Code extension storage (Cline 3) | ✅ usage, cost, waste |
| Roo Code | VS Code extension storage | ✅ usage, cost, waste |
| Kilo Code | `~/.local/share/kilo/kilo.db` (7.x, Node 22.13+), VS Code extension storage (4.x–5.x) | ✅ usage, cost, waste |

"VS Code extension storage" means VS Code and the editors built on it: Insiders, Cursor, Windsurf, VSCodium, Trae, Kiro, Positron, and remote/WSL servers. Each tool's own `*_HOME` / data-dir variable is respected (`$CLAUDE_CONFIG_DIR`, `$CODEX_HOME`, `$GEMINI_CLI_HOME`, `$QWEN_HOME`, `$COPILOT_HOME`, `$OPENCODE_DB`, `$KILO_DB`, `$CLINE_DIR`, `$XDG_DATA_HOME`).

Not yet: Cursor's own chat, Windsurf's own agent, Amp, Aider. Adding one is a single file. See [CONTRIBUTING.md](CONTRIBUTING.md).

## How accurate is it?

- **Token counts** come straight from the usage your agent logs for each request.
- **Cost** uses API list prices, so on a Pro, Max or ChatGPT plan read it as "what my limits went on". Claude prices are built in. Other models use LiteLLM's public price list, fetched once a day (`--offline` skips it).
- **Each tool counts a little differently**, and tokdoctor evens that out: cached tokens are split from fresh input, thinking tokens count as output, and a request logged twice (Copilot checkpoints, Qwen telemetry, OpenCode's upgraded database, a Cline 3 task resumed in Cline 4) is counted once.
- **OpenCode, Cline, Roo and Kilo** write down what each request cost. tokdoctor uses list prices when it knows the model, and the tool's own number when it doesn't.
- **Waste** is an estimate. Tool output sizes are measured in characters (÷4 for tokens), and "trimmable" assumes a big output could fit in about 1.5k tokens. Every number shows its working in `tokdoctor waste`.

## Privacy

Everything runs on your machine. tokdoctor only reads the folders in the table above, and never writes to them. The only network request is the public price list above, and it sends nothing about you.

## Thanks

I learned each log format by reading the tools' own source: [openai/codex](https://github.com/openai/codex), [google-gemini/gemini-cli](https://github.com/google-gemini/gemini-cli) and [QwenLM/qwen-code](https://github.com/QwenLM/qwen-code), [cline/cline](https://github.com/cline/cline), [RooCodeInc/Roo-Code](https://github.com/RooCodeInc/Roo-Code) and [Kilo-Org/kilocode-legacy](https://github.com/Kilo-Org/kilocode-legacy) (all Apache-2.0), [anomalyco/opencode](https://github.com/anomalyco/opencode) and [Kilo-Org/kilocode](https://github.com/Kilo-Org/kilocode) (MIT), and the event schema that ships with GitHub Copilot CLI. [ccusage](https://github.com/ccusage/ccusage) (MIT) was a useful second opinion on Codex and Copilot. Some of the Gradle and Xcode noise rules were inspired by [RTK](https://github.com/rtk-ai/rtk) (Apache-2.0). tokdoctor's code is its own.

## Author

Built by **Chandra Obula Reddy**, a mobile engineer (Flutter, iOS, Android) who ships apps and open-source packages.

- GitHub: [@ChandraChaan](https://github.com/ChandraChaan)
- LinkedIn: [chandra-obulareddy](https://www.linkedin.com/in/chandra-obulareddy)

If tokdoctor saved you tokens, a ⭐ helps other people find it. And I'd love to see your waste grade. Tag me on LinkedIn.

## License

MIT © Chandra Obula Reddy
