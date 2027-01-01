import type { UnpricedUsage, UsageTokenBucket } from "@rakazo/db";
import { CLAUDE_CODE_PROVIDER_ID } from "../providers/cli-model/claude-code/provider-id.js";
import { catalogModels } from "./model-vision.js";

/**
 * What the calls would cost at the model's list API price, such as calls a subscription covers.
 * Null when the catalog lists no price. `complete` is false when some call left out a count the
 * price charges for, so `usd` is a floor. Uses the base rates, so a model priced in tiers by
 * request size reads as its lowest tier.
 */
export function modelListCost(usage: UnpricedUsage): { usd: number; complete: boolean } | null {
  const claudeCode = usage.provider === CLAUDE_CODE_PROVIDER_ID;
  // The Claude Code CLI runs the same Anthropic models by the same ids.
  const price = catalogModels().getModel(
    claudeCode ? "anthropic" : usage.provider,
    usage.model,
  )?.cost;
  if (!price) return null;
  const rates: Record<UsageTokenBucket, number> = {
    inputTokens: price.input,
    outputTokens: price.output,
    cacheReadTokens: price.cacheRead,
    cacheWriteTokens: price.cacheWrite,
  };
  const charged = (Object.keys(rates) as UsageTokenBucket[]).filter((bucket) => rates[bucket] > 0);
  if (charged.length === 0) return null;
  // The Claude Code CLI reports every count, and Pi stores its zero cache counts as absent.
  const absentMeansZero = (bucket: UsageTokenBucket) =>
    claudeCode && (bucket === "cacheReadTokens" || bucket === "cacheWriteTokens");
  return {
    usd: charged.reduce((sum, b) => sum + (usage.tokens[b] ?? 0) * rates[b], 0) / 1_000_000,
    complete: charged.every((b) => usage.counted[b] === usage.calls || absentMeansZero(b)),
  };
}
