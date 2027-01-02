/** USD per million tokens. Fitted against 392 `cost-state` rows in the 2026-09-20 audit. */
export interface PriceRow {
  /** Matched at a model-id boundary: the id itself, or followed by a -YYYYMMDD or [..] suffix. */
  modelPrefix: string;
  /** ISO date. The latest row at or before a request's timestamp wins. */
  effectiveFrom: string;
  input: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  output: number;
  /** Rates for every component, output included, once the prompt is strictly above `abovePromptTokens`. */
  longPrompt?: LongPromptPrice;
}

/** Prompt tokens are input + cache read + cache write, the sum session-graph stores as `context_tokens`. */
export interface LongPromptPrice {
  abovePromptTokens: number;
  input: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  output: number;
}

/** Bump on any edit to PRICE_TABLE. The cost report prints it in its footer. */
export const PRICE_TABLE_VERSION = 7;

const OPUS = { input: 5.0, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10.0, output: 25.0 };
const OPUS_5_5 = { input: 4.0, cacheRead: 0.2, cacheWrite5m: 5.0, cacheWrite1h: 8.0, output: 20.0 };
const SONNET = { input: 2.0, cacheRead: 0.2, cacheWrite5m: 2.5, cacheWrite1h: 4.0, output: 10.0 };
// Fable 5.1's cache read is 0.025 of input, not the 0.1 Fable 5 and most other models use.
// Reading it as 0.1 overstated the 2026-09-20 audit by about $1,700; prices.test pins the ratio.
const FABLE_5_1 = { input: 10.0, cacheRead: 0.25, cacheWrite5m: 12.5, cacheWrite1h: 20.0, output: 50.0 };
const FABLE_5 = { ...FABLE_5_1, cacheRead: 1.0 };
// Published Fable 5.2 rates, read 2026-11-15; the Claude CLI's costUSD sample fits them exactly.
const FABLE_5_2 = { input: 8.0, cacheRead: 0.2, cacheWrite5m: 10.0, cacheWrite1h: 16.0, output: 40.0 };
const SONNET_5_5 = { input: 2.0, cacheRead: 0.2, cacheWrite5m: 2.5, cacheWrite1h: 4.0, output: 10.0 };
const SONNET_5_5_CHEAP_READ = { ...SONNET_5_5, cacheRead: 0.1 };
const OPUS_5_6 = { input: 4.0, cacheRead: 0.2, cacheWrite5m: 5.0, cacheWrite1h: 8.0, output: 20.0 };
const SONNET_5_6 = { input: 2.0, cacheRead: 0.1, cacheWrite5m: 2.5, cacheWrite1h: 4.0, output: 10.0 };
const HAIKU = { input: 1.0, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2.0, output: 5.0 };
const HAIKU_5_5 = {
  input: 0.1, cacheRead: 0.01, cacheWrite5m: 0.125, cacheWrite1h: 0.2, output: 0.5,
  longPrompt: { abovePromptTokens: 100_000, input: 0.5, cacheRead: 0.05, cacheWrite5m: 0.625, cacheWrite1h: 1.0, output: 2.5 },
};
const FREE = { input: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0 };

const GENESIS = "2026-01-01";

export const PRICE_TABLE: readonly PriceRow[] = [
  // Opus, Sonnet, Fable, Mythos and Haiku 5.5 rows checked against the platform.claude.com pricing
  // page and release notes, read 2026-10-29. Sonnet 5's $2/$10 rate is permanent from 2026-08-10.
  // Opus 5.6 and Sonnet 5.6, from https://platform.claude.com/docs/en/about-claude/pricing, read 2027-01-01.
  { modelPrefix: "claude-opus-5-6", effectiveFrom: GENESIS, ...OPUS_5_6 },
  { modelPrefix: "claude-sonnet-5-6", effectiveFrom: GENESIS, ...SONNET_5_6 },
  { modelPrefix: "claude-opus-5-5", effectiveFrom: GENESIS, ...OPUS_5_5 },
  { modelPrefix: "claude-opus-5", effectiveFrom: GENESIS, ...OPUS },
  { modelPrefix: "claude-opus-4-8", effectiveFrom: GENESIS, ...OPUS },
  { modelPrefix: "claude-sonnet-5-5", effectiveFrom: GENESIS, ...SONNET_5_5 },
  // Release notes: the Sonnet 5.5 cache read dropped to $0.10/MTok on 2026-10-07; no other rate changed.
  { modelPrefix: "claude-sonnet-5-5", effectiveFrom: "2026-10-07", ...SONNET_5_5_CHEAP_READ },
  { modelPrefix: "claude-sonnet-5", effectiveFrom: GENESIS, ...SONNET },
  { modelPrefix: "claude-fable-5-2", effectiveFrom: GENESIS, ...FABLE_5_2 },
  { modelPrefix: "claude-fable-5-1", effectiveFrom: GENESIS, ...FABLE_5_1 },
  { modelPrefix: "claude-mythos-5-1", effectiveFrom: GENESIS, ...FABLE_5_1 },
  { modelPrefix: "claude-fable-5", effectiveFrom: GENESIS, ...FABLE_5 },
  // Long-prompt tier per request, prompt = input + cache read + cache write; also in Claude Code
  // 2.1.296's bundled catalog, pricing_tiers.haiku_55.
  { modelPrefix: "claude-haiku-5-5", effectiveFrom: GENESIS, ...HAIKU_5_5 },
  { modelPrefix: "claude-haiku-4-5", effectiveFrom: GENESIS, ...HAIKU },
  { modelPrefix: "<synthetic>", effectiveFrom: GENESIS, ...FREE },
];

/**
 * The longest prefix that matches the model at an id boundary, then the latest row effective at `ts`.
 * Returns null for a model no row covers: an unknown model is unpriced, never defaulted,
 * because a default silently prices a new model at an old model's rate.
 */
export function findPrice(model: string, ts: string, prices: readonly PriceRow[] = PRICE_TABLE): PriceRow | null {
  let best: PriceRow | null = null;
  for (const row of prices) {
    if (!matchesAtBoundary(model, row.modelPrefix)) continue;
    if (row.effectiveFrom > ts) continue;
    if (best && !isBetterMatch(row, best)) continue;
    best = row;
  }
  return best;
}

function isBetterMatch(row: PriceRow, best: PriceRow): boolean {
  if (row.modelPrefix.length !== best.modelPrefix.length) return row.modelPrefix.length > best.modelPrefix.length;
  return row.effectiveFrom > best.effectiveFrom;
}

// A bare startsWith lets claude-opus-5 price claude-opus-5-5 at the older model's rates.
function matchesAtBoundary(model: string, prefix: string): boolean {
  if (!model.startsWith(prefix)) return false;
  const rest = model.slice(prefix.length);
  return rest === "" || rest.startsWith("[") || /^-\d{8}(\[.*\])?$/.test(rest);
}
