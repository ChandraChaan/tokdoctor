# Changelog

## 0.2.0

Seven more tools, in the same report.

- Reads **Gemini CLI, Qwen Code, GitHub Copilot CLI, OpenCode, Cline, Roo Code and Kilo Code**, next to Claude Code and Codex. `--source` takes any of them, comma-separated.
- Each tool's quirks are handled so nothing is counted twice: Copilot's checkpoints and shutdown totals, Qwen's telemetry copies, Gemini's rewritten records and old `.json` sessions, OpenCode's 1.x → 2.x upgrade and forks, Cline 3 tasks resumed in Cline 4, Kilo's imported tasks.
- Cline, Roo and Kilo are found in VS Code and the editors built on it (Cursor, Windsurf, VSCodium, Insiders and more), including remote servers.
- Prices for the newest GPT-5/6, Gemini 2.5–3.8 and DeepSeek models are built in, with long-context rates, so `--offline` prices them too. Model names from Copilot, OpenRouter, Bedrock and Vertex are understood.
- Uses the tool's own recorded cost when the model isn't in any price list.
- `fix` also writes `.geminiignore`, `.clineignore`, `.rooignore` and `.kilocodeignore` when it sees those tools in a project, and the waste finder reads GEMINI.md, QWEN.md, AGENTS.md and Copilot instructions as startup context.

## 0.1.0

First release.

- Reads Claude Code and Codex CLI logs. Token usage, API-equivalent cost, by day, project, model and tool.
- Waste finder: huge tool outputs, prompt cache rebuilt after breaks or model switches, generated files read, unchanged files read again, screenshots, long conversations, startup size.
- `run` and `trim`: shorter build and test logs, with Flutter, Gradle, Xcode and CocoaPods rules. Same exit code, full log kept.
- `fix`: blocks generated and vendored files for the agent (Claude Code deny rules, `.cursorignore`), monorepo aware.
- `wrapped`: a shareable card (SVG, plus HTML with PNG download).
