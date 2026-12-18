import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ApiCall, Usage } from './types.js';

/** Dollars per million tokens. */
export interface Price {
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
  /** Some models charge more once the prompt passes a size. */
  longContext?: { above: number; price: Omit<Price, 'longContext'> };
}

// Anthropic bills cache writes at 1.25x (5 min) or 2x (1 hour) of input, and reads at a
// per-model discount. List prices, checked Nov 2026.
const anthropic = (input: number, output: number, cacheRead = input * 0.1): Price => ({
  input,
  output,
  cacheWrite5m: input * 1.25,
  cacheWrite1h: input * 2,
  cacheRead,
});

// OpenAI has no cache write premium, only a cheaper rate for cached input.
const openai = (input: number, output: number, cacheRead: number): Price => ({
  input,
  output,
  cacheWrite5m: input,
  cacheWrite1h: input,
  cacheRead,
});

const BUILT_IN: Array<[string, Price]> = [
  ['claude-fable-5-2', anthropic(8, 40, 0.2)],
  ['claude-mythos-5-2', anthropic(8, 40, 0.2)],
  ['claude-fable-5-1', anthropic(10, 50, 0.25)],
  ['claude-mythos-5-1', anthropic(10, 50, 0.25)],
  ['claude-fable-5', anthropic(10, 50, 1)],
  ['claude-mythos-5', anthropic(10, 50, 1)],
  ['claude-opus-5-5', anthropic(4, 20, 0.2)],
  ['claude-opus-5', anthropic(5, 25)],
  ['claude-opus-4-8', anthropic(5, 25)],
  ['claude-opus-4-7', anthropic(5, 25)],
  ['claude-opus-4-6', anthropic(5, 25)],
  ['claude-opus-4-5', anthropic(5, 25)],
  ['claude-opus-4-1', anthropic(15, 75)],
  ['claude-opus-4', anthropic(15, 75)],
  ['claude-sonnet-5-5', anthropic(2, 10, 0.1)],
  ['claude-sonnet-5', anthropic(2, 10)],
  ['claude-sonnet-4-6', anthropic(3, 15)],
  ['claude-sonnet-4', { ...anthropic(3, 15), longContext: { above: 200_000, price: anthropic(6, 22.5) } }],
  ['claude-haiku-5-5', { ...anthropic(0.1, 0.5), longContext: { above: 100_000, price: anthropic(0.5, 2.5) } }],
  ['claude-haiku-4-5', anthropic(1, 5)],
  ['claude-3-7-sonnet', anthropic(3, 15)],
  ['claude-3-5-sonnet', anthropic(3, 15)],
  ['claude-3-5-haiku', anthropic(0.8, 4)],
  ['claude-3-opus', anthropic(15, 75)],
  ['claude-3-haiku', anthropic(0.25, 1.25)],
  // Offline fallback for Codex models. Online prices (below) win when available.
  ['gpt-5-nano', openai(0.05, 0.4, 0.005)],
  ['gpt-5-mini', openai(0.25, 2, 0.025)],
  ['gpt-5', openai(1.25, 10, 0.125)],
  ['gpt-4.1-mini', openai(0.4, 1.6, 0.1)],
  ['gpt-4.1', openai(2, 8, 0.5)],
  ['o4-mini', openai(1.1, 4.4, 0.275)],
  ['o3', openai(2, 8, 0.5)],
].sort((a, b) => (b[0] as string).length - (a[0] as string).length) as Array<[string, Price]>;

const PRICE_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const DAY = 24 * 60 * 60 * 1000;

export function normalizeModel(model: string): string {
  return model
    .toLowerCase()
    .replace(/^(anthropic|openai|bedrock|vertex_ai)[./]/, '')
    .replace(/^(us|eu|apac|global)\.anthropic\./, '')
    .replace(/\[1m\]$/, '')
    .replace(/@\d{8}$/, '');
}

export class PriceBook {
  private online = new Map<string, Price>();
  private cache = new Map<string, Price | undefined>();
  readonly unknown = new Set<string>();

  lookup(model: string): Price | undefined {
    if (this.cache.has(model)) return this.cache.get(model);
    const id = normalizeModel(model);
    let price: Price | undefined;
    // Our own Claude table is kept current; LiteLLM sometimes lags on new Claude models.
    if (id.startsWith('claude-')) price = this.builtIn(id) ?? this.online.get(id);
    else price = this.online.get(id) ?? this.builtIn(id);
    if (!price) this.unknown.add(model);
    this.cache.set(model, price);
    return price;
  }

  cost(call: Pick<ApiCall, 'model' | 'usage' | 'fast'>): number | null {
    let p: Omit<Price, 'longContext'> | undefined = this.lookup(call.model);
    if (!p) return null;
    const u = call.usage;
    const lc = (p as Price).longContext;
    if (lc && u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h > lc.above) p = lc.price;
    return usageCost(u, p) * (call.fast ? fastMultiplier(call.model) : 1);
  }

  private builtIn(id: string): Price | undefined {
    for (const [prefix, price] of BUILT_IN) if (id.startsWith(prefix)) return price;
    return undefined;
  }

  /** Loads LiteLLM's public price list (cached for a day). Sends nothing about you. */
  async loadOnline(): Promise<boolean> {
    const dir = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'tokdoctor');
    const file = join(dir, 'prices.json');
    let raw: string | undefined;
    try {
      const s = await stat(file);
      if (Date.now() - s.mtimeMs < DAY) raw = await readFile(file, 'utf8');
    } catch {}
    if (!raw) {
      try {
        const res = await fetch(PRICE_URL, { signal: AbortSignal.timeout(5000) });
        if (res.ok) {
          raw = await res.text();
          await mkdir(dir, { recursive: true });
          await writeFile(file, raw);
        }
      } catch {}
    }
    if (!raw) {
      try {
        raw = await readFile(file, 'utf8'); // stale is better than nothing
      } catch {
        return false;
      }
    }
    try {
      const data = JSON.parse(raw) as Record<string, Record<string, number>>;
      for (const [key, v] of Object.entries(data)) {
        if (typeof v?.input_cost_per_token !== 'number') continue;
        const input = v.input_cost_per_token * 1e6;
        const price: Price = {
          input,
          output: (v.output_cost_per_token ?? 0) * 1e6,
          cacheWrite5m: (v.cache_creation_input_token_cost ?? v.input_cost_per_token) * 1e6,
          cacheWrite1h:
            (v.cache_creation_input_token_cost_above_1hr ??
              (v.cache_creation_input_token_cost ? v.input_cost_per_token * 2 : v.input_cost_per_token)) * 1e6,
          cacheRead: (v.cache_read_input_token_cost ?? v.input_cost_per_token) * 1e6,
        };
        const id = normalizeModel(key);
        if (!this.online.has(id)) this.online.set(id, price);
      }
      this.cache.clear();
      return true;
    } catch {
      return false;
    }
  }
}

/** Fast / priority mode premiums. Most are 2x; a few older ones were much higher. */
export function fastMultiplier(model: string): number {
  const id = normalizeModel(model);
  if (/^claude-opus-4-[67]/.test(id)) return 6;
  if (/^gpt-5\.5/.test(id)) return 2.5;
  return 2;
}

export function usageCost(u: Usage, p: Omit<Price, 'longContext'>): number {
  return (
    (u.input * p.input +
      u.output * p.output +
      u.cacheWrite5m * p.cacheWrite5m +
      u.cacheWrite1h * p.cacheWrite1h +
      u.cacheRead * p.cacheRead) /
    1e6
  );
}
