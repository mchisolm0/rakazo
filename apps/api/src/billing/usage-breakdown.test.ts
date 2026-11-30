import { expect, it } from "vitest";
import { withApiCost } from "./usage-breakdown.js";

it("keeps an unknown cost unknown when no call is left to price", () => {
  const model = { provider: "fixture", model: "fixture-image", costUsd: null, incomplete: [] };
  expect(withApiCost(model, undefined)).toMatchObject({ apiCostUsd: null, incomplete: [] });
});
