export type Source = 'claude' | 'codex';

export const SOURCE_LABEL: Record<Source, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
};

export interface Usage {
  input: number; // uncached input tokens
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
}

/** One request to the model, as recorded by the agent. */
export interface ApiCall {
  ts: number;
  model: string;
  usage: Usage;
  fast: boolean;
  /** Filled in after prices are loaded. null = we don't know this model's price. */
  cost: number | null;
}

export type ToolKind = 'read' | 'write' | 'command' | 'other';

/** A tool call and the size of what came back from it. */
export interface ToolEvent {
  ts: number;
  tool: string;
  kind: ToolKind;
  /** File path for reads/writes, the command line for shell calls. */
  target?: string;
  /** Path plus range, so partial reads of the same file aren't treated as repeats. */
  readKey?: string;
  resultTokens: number;
  images: number;
}

/** One conversation thread: a session file, or a subagent's file inside a session. */
export interface Thread {
  key: string;
  source: Source;
  sessionId: string;
  cwd: string;
  project: string;
  sidechain: boolean;
  calls: ApiCall[];
  tools: ToolEvent[];
  compactions: number[];
}

export interface Range {
  since: number;
  until: number;
  label: string;
}

export const contextSize = (u: Usage) => u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
export const totalTokens = (u: Usage) => contextSize(u) + u.output;
