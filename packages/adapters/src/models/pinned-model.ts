import { usableModelId } from "@rakazo/contracts";
import { canonicalPiProviderId } from "@rakazo/contracts/model-provider";
import { liveCatalogEntry } from "../runtime/pi/models/pi-live-catalog.js";
import { LOCAL_PROVIDER_ID, localModelIds } from "../runtime/pi/models/pi-local-provider-id.js";
import { listPiCatalog, scriptedCatalogEntry } from "../runtime/pi/models/pi-models.js";
import { OPENAI_COMPATIBLE_PROVIDER_ID } from "../runtime/pi/models/pi-openai-compatible-provider.js";
import { isRunnableLocalModel } from "./deployment-model.js";
import { modelProviderDefinition } from "./model-provider-registry.js";
import type { ModelChoice } from "./model-selection.js";

/** A run pinned to a provider the user has no connection for. */
export const PINNED_PROVIDER_NOT_CONNECTED = "Connect that model provider first";
export const UNKNOWN_PROVIDER_MODEL = "Unknown model for that provider";

export function isCatalogModelChoice(provider: string, modelId: string) {
  return [...listPiCatalog(), scriptedCatalogEntry].some(
    (item) => item.provider === canonicalPiProviderId(provider) && item.id === modelId,
  );
}

/** Why a keyless choice on the operator's local server cannot run, or undefined when it can. */
export function localModelChoiceError(provider: string, modelId: string): string | undefined {
  if (isRunnableLocalModel(provider, modelId)) return undefined;
  return isRunnableLocalModel(provider, localModelIds()[0])
    ? UNKNOWN_PROVIDER_MODEL
    : PINNED_PROVIDER_NOT_CONNECTED;
}

/** Why a pinned model cannot run on the credential that was found for it. */
export function pinnedModelCredentialError(
  choice: ModelChoice,
  credential: { defaultModel: string | null } | null,
): string | undefined {
  if (!choice.modelProvider || !usableModelId(choice.modelId)) return undefined;
  if (choice.modelProvider === LOCAL_PROVIDER_ID) {
    return localModelChoiceError(choice.modelProvider, usableModelId(choice.modelId)!);
  }
  if (!credential) return PINNED_PROVIDER_NOT_CONNECTED;
  // The enabled list lives in the secret, so the run path checks openai-compatible and CLI ids.
  if (
    choice.modelProvider === OPENAI_COMPATIBLE_PROVIDER_ID ||
    modelProviderDefinition(choice.modelProvider)?.cliConnection
  ) {
    return undefined;
  }
  const modelId = usableModelId(choice.modelId);
  if (
    modelId &&
    !isCatalogModelChoice(choice.modelProvider, modelId) &&
    !liveCatalogEntry(choice.modelProvider, modelId) &&
    credential.defaultModel !== modelId
  ) {
    return UNKNOWN_PROVIDER_MODEL;
  }
  return undefined;
}
