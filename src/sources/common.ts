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
}

export const newContext = (): ParseContext => ({ seenRequests: new Set(), seenTools: new Set() });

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

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch']);
const SHELL_TOOLS = new Set(['Bash', 'shell', 'shell_command', 'exec_command', 'local_shell', 'container.exec', 'run_shell_command']);

export function describeTool(name: string, input: Record<string, unknown> | undefined): ToolInfo {
  const i = input ?? {};
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  if (name === 'Read' || name === 'read_file') {
    const path = str(i.file_path) ?? str(i.path) ?? str(i.absolute_path);
    const range = i.offset != null || i.limit != null ? `#${i.offset ?? 0}:${i.limit ?? ''}` : '';
    return { tool: name, kind: 'read', target: path, readKey: path ? path + range : undefined };
  }
  if (WRITE_TOOLS.has(name)) {
    let path = str(i.file_path) ?? str(i.notebook_path) ?? str(i.path);
    if (!path && typeof i.input === 'string') path = /\*\*\* (?:Update|Add) File: (.+)/.exec(i.input)?.[1];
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
  if (name === 'Grep' || name === 'Glob') return { tool: name, kind: 'other', target: str(i.pattern) };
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
