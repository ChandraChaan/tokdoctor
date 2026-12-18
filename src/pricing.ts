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

// OpenAI and Google have no cache write premium, only a cheaper rate for cached input.
const openai = (input: number, output: number, cacheRead: number): Price => ({
  input,
  output,
  cacheWrite5m: input,
  cacheWrite1h: input,
  cacheRead,
});

/** Same, with a higher rate once the prompt passes `above` tokens. Cached reads double too. */
const tiered = (input: number, output: number, cacheRead: number, above: number, longIn: number, longOut: number): Price => ({
  ...openai(input, output, cacheRead),
  longContext: { above, price: openai(longIn, longOut, cacheRead * 2) },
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
  // Offline fallback for other models, from LiteLLM's list on 2026-12-18.
  // Online prices (loadOnline) win whenever they're available.
  ['gpt-6.3-astra', tiered(8, 40, 0.4, 272_000, 16, 60)],
  ['gpt-6.2-astra', tiered(8, 40, 0.4, 272_000, 16, 60)],
  ['gpt-6.2-sol', tiered(2, 10, 0.1, 272_000, 4, 15)],
  ['gpt-6.1-sol', tiered(2, 10, 0.1, 272_000, 4, 15)],
  ['gpt-6.1-terra', tiered(1, 5, 0.05, 272_000, 2, 7.5)],
  ['gpt-6-astra', tiered(10, 50, 1, 272_000, 20, 75)],
  ['gpt-6-sol', tiered(2, 10, 0.2, 272_000, 4, 15)],
  ['gpt-6-luna', tiered(0.1, 0.5, 0.01, 272_000, 0.2, 0.75)],
  ['gpt-5.6-terra', tiered(2, 12, 0.2, 272_000, 4, 18)],
  ['gpt-5.6-luna', tiered(0.2, 1.2, 0.02, 272_000, 0.4, 1.8)],
  ['gpt-5.6', tiered(5, 30, 0.5, 272_000, 10, 45)],
  ['gpt-5.5-pro', tiered(30, 180, 30, 272_000, 60, 270)],
  ['gpt-5.5', tiered(5, 30, 0.5, 272_000, 10, 45)],
  ['gpt-5.4-pro', tiered(30, 180, 30, 272_000, 60, 270)],
  ['gpt-5.4-nano', openai(0.2, 1.25, 0.02)],
  ['gpt-5.4-mini', openai(0.75, 4.5, 0.075)],
  ['gpt-5.4', tiered(2.5, 15, 0.25, 272_000, 5, 22.5)],
  ['gpt-5.3-codex', openai(1.75, 14, 0.175)],
  ['gpt-5.2', openai(1.75, 14, 0.175)],
  ['gpt-5.1-codex-mini', openai(0.25, 2, 0.025)],
  ['gpt-5.1', openai(1.25, 10, 0.125)],
  ['gpt-5-nano', openai(0.05, 0.4, 0.005)],
  ['gpt-5-mini', openai(0.25, 2, 0.025)],
  ['gpt-5', openai(1.25, 10, 0.125)],
  ['gpt-4.1-mini', openai(0.4, 1.6, 0.1)],
  ['gpt-4.1', openai(2, 8, 0.5)],
  ['o4-mini', openai(1.1, 4.4, 0.275)],
  ['o3', openai(2, 8, 0.5)],
  ['gemini-3.8-flash', openai(0.75, 3.75, 0.075)],
  ['gemini-3.7-flash', openai(0.75, 3.75, 0.075)],
  ['gemini-3.6-flash', openai(0.75, 3.75, 0.075)],
  ['gemini-3.5-flash-lite', openai(0.3, 2.5, 0.03)],
  ['gemini-3.5-flash', openai(1.5, 9, 0.15)],
  ['gemini-3.1-pro', tiered(2, 12, 0.2, 200_000, 4, 18)],
  ['gemini-3.1-flash-lite', openai(0.25, 1.5, 0.025)],
  ['gemini-3-pro', tiered(2, 12, 0.2, 200_000, 4, 18)],
  ['gemini-3-flash', openai(0.5, 3, 0.05)],
  ['gemini-2.5-pro', tiered(1.25, 10, 0.125, 200_000, 2.5, 15)],
  ['gemini-2.5-flash-lite', openai(0.1, 0.4, 0.01)],
  ['gemini-2.5-flash', openai(0.3, 2.5, 0.03)],
  ['deepseek-chat', openai(0.28, 0.42, 0.028)],
  ['deepseek-reasoner', openai(0.28, 0.42, 0.028)],
].sort((a, b) => (b[0] as string).length - (a[0] as string).length) as Array<[string, Price]>;

const PRICE_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const DAY = 24 * 60 * 60 * 1000;

// Provider prefixes that tools and price lists put in front of the model name,
// e.g. "github_copilot/gpt-5.5", "openrouter/anthropic/claude-sonnet-4.5", "models/gemini-3.1-pro".
const PROVIDER_PREFIX =
  /^(?:anthropic|openai|bedrock|bedrock_converse|vertex_ai|vertex|gemini|google|models|github_copilot|copilot|openrouter|azure|azure_ai|xai|deepseek|qwen|moonshotai|mistral|groq|together_ai|fireworks_ai|ollama)[./]/;

export function normalizeModel(model: string): string {
  let id = model.toLowerCase().trim();
  for (let i = 0; i < 3 && PROVIDER_PREFIX.test(id); i++) id = id.replace(PROVIDER_PREFIX, '');
  id = id
    .replace(/^(us|eu|apac|global)\.anthropic\./, '')
    .replace(/\[1m\]$/, '')
    .replace(/@\d{8}$/, '');
  // Copilot and OpenRouter write Claude versions with dots: claude-sonnet-4.5 -> claude-sonnet-4-5
  if (id.startsWith('claude-')) id = id.replace(/(\d)\.(\d)/g, '$1-$2');
  return id;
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
      // Plain names first ("gpt-5.5"), so a reseller's entry ("github_copilot/gpt-5.5") only fills gaps.
      const entries = Object.entries(data).sort((a, b) => Number(a[0].includes('/')) - Number(b[0].includes('/')));
      for (const [key, v] of entries) {
        const price = litellmPrice(v);
        if (!price) continue;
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

/** Converts one LiteLLM entry (dollars per token) to a Price (dollars per million). */
export function litellmPrice(v: Record<string, number> | undefined): Price | undefined {
  if (typeof v?.input_cost_per_token !== 'number') return undefined;
  const num = (k: string) => (typeof v[k] === 'number' ? v[k] * 1e6 : undefined);
  const input = v.input_cost_per_token * 1e6;
  const write = num('cache_creation_input_token_cost');
  const price: Price = {
    input,
    output: num('output_cost_per_token') ?? 0,
    cacheWrite5m: write ?? input,
    cacheWrite1h: num('cache_creation_input_token_cost_above_1hr') ?? (write ? input * 2 : input),
    cacheRead: num('cache_read_input_token_cost') ?? input,
  };
  // Some models cost more once the prompt passes a size: 200k for Gemini, 272k for newer GPTs.
  for (const above of [100, 128, 200, 272]) {
    const s = `_above_${above}k_tokens`;
    const longIn = num(`input_cost_per_token${s}`);
    if (longIn === undefined) continue;
    const scale = longIn / input; // for any rate the list doesn't give at the higher tier
    price.longContext = {
      above: above * 1000,
      price: {
        input: longIn,
        output: num(`output_cost_per_token${s}`) ?? price.output * scale,
        cacheWrite5m: num(`cache_creation_input_token_cost${s}`) ?? price.cacheWrite5m * scale,
        cacheWrite1h: num(`cache_creation_input_token_cost_above_1hr${s}`) ?? price.cacheWrite1h * scale,
        cacheRead: num(`cache_read_input_token_cost${s}`) ?? price.cacheRead * scale,
      },
    };
    break;
  }
  return price;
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
