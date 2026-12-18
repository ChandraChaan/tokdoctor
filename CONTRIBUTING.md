# Contributing to tokdoctor

Thanks for helping. tokdoctor is small on purpose: plain TypeScript, no runtime dependencies, fast enough to run on every `npx`.

## Getting started

```bash
git clone https://github.com/ChandraChaan/tokdoctor
cd tokdoctor
npm install
npm test          # builds and runs the tests
node dist/cli.js  # runs against your own logs
```

## Good first contributions

- **A new log source.** Cursor's own chat, Windsurf, Amp, Aider, Goose. Each one is a single file in `src/sources/` (see below).
- **Better trimming for a tool you use.** Add a real (anonymized) log to `test/fixtures/`, a test that says what must survive, and the rule in `src/trim.ts`.
- **A new waste check.** If you keep seeing the same waste in your sessions, open an issue with what it looks like.
- **Windows and Linux testing.** Most of the development happens on macOS.

## Adding a log source

A source turns a tool's log files into `Thread`s (see `src/types.ts`): the API calls with their token usage, and the tool calls with the size of what came back.

1. Create `src/sources/<tool>.ts` with two functions, modelled on `claude.ts` and `codex.ts`:
   - `<tool>Files(sinceMs)` finds log files changed since a date.
   - `read<Tool>File(file, ctx)` parses one file into a `Thread`, or several when one file holds many sessions (OpenCode's database) or subagents (Copilot). Use `describeTool()` and `measure()` from `common.ts` so tool calls are classified the same way everywhere, and add the tool's names for read/write/shell there if they're new.
   - Find out how the tool can log the same request twice (checkpoints, telemetry, resumed or forked sessions) and use `ctx.seenRequests` so it counts once.
2. Register it in the `READERS` list in `src/load.ts`, and add the name to `Source` in `src/types.ts`.
3. Add a small fixture and a test in `test/tokdoctor.test.mjs`. Write the fixture by hand or generate it in code, like the existing ones (`test/fixtures/`), so no real logs end up in the repo.

Please never commit real session logs. They contain code and conversations.

## Style

- Keep it dependency-free.
- Small functions, plain names, comments only where the *why* isn't obvious.
- Output is for humans first. If a number appears, someone should be able to tell where it came from.

## Pull requests

Run `npm test` before opening one. Describe what you changed and, for trimming or waste rules, show a before/after.
