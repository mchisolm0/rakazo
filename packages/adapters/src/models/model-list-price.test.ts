import { expect, it } from "vitest";
import { CLAUDE_CODE_PROVIDER_ID } from "../providers/cli-model/claude-code/provider-id.js";
import { modelListCost } from "./model-list-price.js";
import { catalogModels } from "./model-vision.js";

const calls = (provider: string, model: string, missing: { input?: true; cache?: true } = {}) => ({
  provider,
  model,
  calls: 2,
  counted: {
    inputTokens: missing.input ? 1 : 2,
    outputTokens: 2,
    cacheReadTokens: missing.cache ? 1 : 2,
    cacheWriteTokens: missing.cache ? 1 : 2,
  },
  tokens: {
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cacheReadTokens: 1_000_000,
    cacheWriteTokens: 1_000_000,
  },
});
const sonnet = "claude-sonnet-5-5";

it("prices Claude Code's calls at the same Anthropic model's list rates", () => {
  const rates = catalogModels().getModel("anthropic", sonnet)!.cost;
  const cost = modelListCost(calls(CLAUDE_CODE_PROVIDER_ID, sonnet));
  expect(cost?.usd).toBeCloseTo(rates.input + rates.output + rates.cacheRead + rates.cacheWrite);
  expect(cost?.complete).toBe(true);
});

it("reads a missing count as a floor, except Claude Code's absent cache counts, which are zero", () => {
  expect(modelListCost(calls(CLAUDE_CODE_PROVIDER_ID, sonnet, { cache: true }))?.complete).toBe(
    true,
  );
  expect(modelListCost(calls(CLAUDE_CODE_PROVIDER_ID, sonnet, { input: true }))?.complete).toBe(
    false,
  );
  expect(modelListCost(calls("anthropic", sonnet, { cache: true }))?.complete).toBe(false);
});

it("has no price for a model the catalog does not price", () => {
  expect(modelListCost(calls("custom", "in-house-model"))).toBeNull();
});
