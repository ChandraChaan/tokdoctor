import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { ToolKind } from '../types.js';

/** A screenshot costs roughly this much no matter how many bytes the JPEG is. */
export const IMAGE_TOKENS = 1500;
/** Close enough for English text and code. Real tokenizers vary by ±20%. */
export const CHARS_PER_TOKEN = 4;

export interface ParseContext {
  seenRequests: Set<string>;
  seenTools: Set<string>;
  /** Sessions already read from another copy (a database that also has old JSON files). */
  seenSessions: Set<string>;
  /** Things the user should know, such as a log we found but couldn't read. */
  notes: Set<string>;
}

export const newContext = (): ParseContext => ({ seenRequests: new Set(), seenTools: new Set(), seenSessions: new Set(), notes: new Set() });

/** Measures a tool result: plain string, list of content blocks, or anything JSON-ish. */
export function measure(content: unknown): { chars: number; images: number } {
  if (content == null) return { chars: 0, images: 0 };
  if (typeof content === 'string') return { chars: content.length, images: 0 };
  if (Array.isArray(content)) {
    let chars = 0;
    let images = 0;
    for (const block of content) {
      if (block && typeof block === 'object') {
        const b = block as Record<string, unknown>;
        if (b.type === 'image' || b.type === 'input_image') images++;
        else if (typeof b.text === 'string') chars += b.text.length;
        else if (b.content !== undefined) {
          const inner = measure(b.content);
          chars += inner.chars;
          images += inner.images;
        }
      } else if (typeof block === 'string') chars += block.length;
    }
    return { chars, images };
  }
  if (typeof content === 'object') {
    const o = content as Record<string, unknown>;
    if (typeof o.output === 'string') return { chars: o.output.length, images: 0 };
    if (o.content !== undefined) return measure(o.content);
    return { chars: JSON.stringify(content).length, images: 0 };
  }
  return { chars: String(content).length, images: 0 };
}

export const tokensFor = (m: { chars: number; images: number }) =>
  Math.ceil(m.chars / CHARS_PER_TOKEN) + m.images * IMAGE_TOKENS;

export interface ToolInfo {
  tool: string;
  kind: ToolKind;
  target?: string;
  readKey?: string;
}

// Tool names differ per agent. Claude Code: Read/Write/Edit/Bash. Codex: shell, apply_patch.
// Gemini CLI and Qwen Code: read_file, write_file, replace, run_shell_command.
const READ_TOOLS = new Set(['Read', 'read_file', 'read', 'view', 'view_file_chunked', 'readFile', 'read_many_files']);
const WRITE_TOOLS = new Set([
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'apply_patch',
  'write_file',
  'replace',
  'edit',
  'write',
  'create',
  'multiedit',
  'patch',
  'write_to_file',
  'replace_in_file',
  'apply_diff',
  'insert_content',
  'search_and_replace',
  'search_replace',
  'edit_file',
  'editor',
  'editFile',
  'writeFile',
]);
const SHELL_TOOLS = new Set([
  'Bash',
  'bash',
  'shell',
  'shell_command',
  'exec_command',
  'local_shell',
  'container.exec',
  'run_shell_command',
  'execute_command',
  'powershell',
]);
const SEARCH_TOOLS = new Set([
  'Grep',
  'Glob',
  'grep',
  'glob',
  'rg',
  'grep_search',
  'search_file_content',
  'search_files',
  'list_files',
  'codebase_search',
  'search_codebase',
]);

const pathOf = (i: Record<string, unknown>): string | undefined => {
  for (const k of ['file_path', 'filePath', 'path', 'absolute_path', 'notebook_path', 'target_file'])
    if (typeof i[k] === 'string') return i[k] as string;
  return undefined;
};

export function describeTool(name: string, input: Record<string, unknown> | undefined): ToolInfo {
  const i = input ?? {};
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  // Copilot CLI gives some models one tool for everything: {command: view|create|str_replace|insert}.
  if (name === 'str_replace_editor') return describeTool(i.command === 'view' ? 'view' : 'edit', i);
  // Cline 4 batches: read_files {files: [{path, start_line, end_line}]}, run_commands {commands: [...]}.
  if (name === 'read_files' && Array.isArray(i.files)) {
    const files = i.files.map((f: any) => (typeof f === 'string' ? { path: f } : f ?? {}));
    if (files.length === 1) return { ...describeTool('read_file', files[0]), tool: name };
    return { tool: name, kind: 'read', target: files.map((f: any) => f.path).join(', ') };
  }
  if (name === 'run_commands' && Array.isArray(i.commands))
    return { tool: name, kind: 'command', target: i.commands.map((c: any) => (typeof c === 'string' ? c : c?.command)).join(' && ') };
  if (READ_TOOLS.has(name)) {
    if (name === 'read_many_files') {
      const globs = Array.isArray(i.include) ? i.include.join(', ') : Array.isArray(i.paths) ? i.paths.join(', ') : undefined;
      return { tool: name, kind: 'read', target: globs };
    }
    const path = pathOf(i);
    const from = i.offset ?? i.start_line ?? i.startLine ?? (Array.isArray(i.view_range) ? i.view_range[0] : undefined);
    const to = i.limit ?? i.end_line ?? i.endLine ?? (Array.isArray(i.view_range) ? i.view_range[1] : undefined);
    const range = from != null || to != null ? `#${from ?? 0}:${to ?? ''}` : '';
    return { tool: name, kind: 'read', target: path, readKey: path ? path + range : undefined };
  }
  if (WRITE_TOOLS.has(name)) {
    let path = pathOf(i);
    const patch = str(i.input) ?? str(i.patch) ?? str(i.patchText);
    if (!path && patch) path = /\*\*\* (?:Update|Add) File: (.+)/.exec(patch)?.[1];
    return { tool: name, kind: 'write', target: path };
  }
  if (SHELL_TOOLS.has(name)) {
    let cmd: string | undefined;
    if (Array.isArray(i.command)) {
      const parts = i.command.map(String);
      // ["bash", "-lc", "the real command"]
      cmd = parts.length >= 3 && /^(ba|z)?sh$/.test(basename(parts[0])) && parts[1].startsWith('-') ? parts.slice(2).join(' ') : parts.join(' ');
    } else cmd = str(i.command) ?? str(i.cmd);
    return { tool: name, kind: 'command', target: cmd };
  }
  if (SEARCH_TOOLS.has(name)) return { tool: name, kind: 'other', target: str(i.pattern) ?? str(i.query) ?? str(i.regex) };
  return { tool: name, kind: 'other' };
}

/** Readable project name from a working directory. */
export function projectName(cwd: string): string {
  if (!cwd) return '(unknown)';
  if (/scratch-workspaces|^\/(private\/)?(tmp|var\/folders)\//.test(cwd)) return '(no project folder)';
  if (cwd === homedir()) return '(home folder)';
  const root = cwd.split(/[\\/]\.claude[\\/]worktrees[\\/]/)[0].replace(/[\\/]+$/, '');
  return basename(root) || root;
}

/** Recursively lists files under dir that match `want` and changed on or after sinceMs. */
export async function findFiles(dir: string, want: (name: string) => boolean, sinceMs: number): Promise<string[]> {
  const out: string[] = [];
  const walk = async (d: string) => {
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && want(e.name)) {
        try {
          if ((await stat(p)).mtimeMs >= sinceMs) out.push(p);
        } catch {}
      }
    }
  };
  await walk(dir);
  return out;
}
