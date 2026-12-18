# Changelog

## 0.1.0

First release.

- Reads Claude Code and Codex CLI logs. Token usage, API-equivalent cost, by day, project, model and tool.
- Waste finder: huge tool outputs, prompt cache rebuilt after breaks or model switches, generated files read, unchanged files read again, screenshots, long conversations, startup size.
- `run` and `trim`: shorter build and test logs, with Flutter, Gradle, Xcode and CocoaPods rules. Same exit code, full log kept.
- `fix`: blocks generated and vendored files for the agent (Claude Code deny rules, `.cursorignore`), monorepo aware.
- `wrapped`: a shareable card (SVG, plus HTML with PNG download).
