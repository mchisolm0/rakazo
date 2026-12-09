import type { OutgoingDraft, OutgoingDraftRecipientFormat } from "@rakazo/contracts";
import {
  CATALOG_APPROVAL_TOOL,
  draftBatchEntry,
  MAX_EMAIL_DRAFT_RECIPIENTS,
  OutgoingDraftValues,
  outgoingDraftAnswer,
  parseEmailRecipients,
  serializeDraftRecipients,
  validateOutgoingDraftEdit,
} from "@rakazo/contracts";
import { BACKGROUND_HELPER_TRIGGER, isApprovalAskBlock } from "@rakazo/core";
import { z } from "zod";
import type { Prisma, PrismaClient } from "../database/client.js";
import { JsonObject, readJsonColumn } from "../database/json-column.js";
import { THREAD_LOCK_TRANSACTION_OPTIONS } from "../database/transaction-retry.js";
import { contentEncryptionOf } from "../encryption/content-encryption.js";
import { appendEventInTransaction } from "./events.js";
import { changeMessageBlocks, pendingAskIn } from "./message-blocks.js";

const DraftAnswer = z.strictObject({ outgoingDraft: OutgoingDraftValues });
const CatalogRequest = z
  .tuple(
    [
      z.literal(CATALOG_APPROVAL_TOOL),
      z.string().endsWith("_execute_tool"),
      z.looseObject({ arguments: JsonObject }),
    ],
    z.json(),
  )
  .refine((request) => request.length <= 4);
const BoundRequest = z.tuple([
  z.literal(CATALOG_APPROVAL_TOOL),
  z.literal("direct"),
  z.looseObject({ route: JsonObject, args: JsonObject }),
]);

function extractOriginalList(
  raw: unknown,
  format: OutgoingDraftRecipientFormat,
  required: boolean,
): string[] | undefined {
  const max = format === "single" ? 1 : MAX_EMAIL_DRAFT_RECIPIENTS;
  if (Array.isArray(raw)) {
    if (format !== "array" && format !== "string_or_array") return undefined;
    if (raw.length > max) return undefined;
    const addresses: string[] = [];
    for (const item of raw) {
      if (typeof item !== "string") return undefined;
      const parsed = parseEmailRecipients(item, { max: 1 });
      if (parsed?.length !== 1) return undefined;
      addresses.push(parsed[0]!);
    }
    return required && addresses.length === 0 ? undefined : addresses;
  }
  if (typeof raw === "string") {
    if (format === "array") return undefined;
    return parseEmailRecipients(raw, { allowEmpty: !required, max });
  }
  return undefined;
}

function matchesOriginalRecipients(
  original: Record<string, unknown>,
  key: string,
  expectedValue: string | undefined,
  format: OutgoingDraftRecipientFormat,
  required: boolean,
): boolean {
  const max = format === "single" ? 1 : MAX_EMAIL_DRAFT_RECIPIENTS;
  const expected = parseEmailRecipients(expectedValue ?? "", { allowEmpty: !required, max });
  if (!expected) return false;
  if (!Object.hasOwn(original, key)) return !required && expected.length === 0;
  const actual = extractOriginalList(original[key], format, required);
  return Boolean(
    actual &&
      actual.length === expected.length &&
      actual.every((item, index) => item === expected[index]),
  );
}

function matchesOriginalSplitTo(
  original: Record<string, unknown>,
  toKey: string,
  extraToKey: string,
  expectedValue: string,
): boolean {
  const expected = parseEmailRecipients(expectedValue, { max: MAX_EMAIL_DRAFT_RECIPIENTS });
  if (!expected) return false;
  if (!Object.hasOwn(original, toKey)) return false;
  const primary = extractOriginalList(original[toKey], "single", true);
  if (!primary) return false;
  const extra = Object.hasOwn(original, extraToKey)
    ? extractOriginalList(original[extraToKey], "array", false)
    : [];
  if (!extra) return false;
  const actual = [...primary, ...extra];
  return (
    actual.length === expected.length && actual.every((item, index) => item === expected[index])
  );
}

function applyEmailRecipients(
  updated: Record<string, unknown>,
  original: Record<string, unknown>,
  key: string,
  value: string | undefined,
  format: OutgoingDraftRecipientFormat,
) {
  const serialized = serializeDraftRecipients(value, format, Array.isArray(original[key]));
  if (serialized !== undefined) {
    updated[key] = serialized;
  } else if (Array.isArray(original[key]) && original[key].length === 0) {
    updated[key] = [];
  } else {
    delete updated[key];
  }
}

export function editOutgoingDraft(
  effect: { id: string; request: unknown },
  draft: OutgoingDraft,
  answer: string,
) {
  let decoded: unknown;
  try {
    decoded = JSON.parse(answer);
  } catch {
    return undefined;
  }
  const parsed = DraftAnswer.safeParse(decoded);
  if (!parsed.success) return undefined;
  const values = validateOutgoingDraftEdit(draft, parsed.data.outgoingDraft);
  if (!values) return undefined;

  const edit = (args: Record<string, unknown>): Record<string, unknown> | undefined => {
    const batch = draft.batch;
    const entry = batch ? draftBatchEntry(args, batch) : undefined;
    if (batch && !entry) return undefined;
    const original = entry?.args ?? args;
    const updated: Record<string, unknown> = { ...original };

    if (values.kind === "message" && draft.values.kind === "message") {
      if (
        original[draft.keys.to] !== draft.values.to ||
        original[draft.keys.body] !== draft.values.body
      )
        return undefined;
      updated[draft.keys.to] = values.to;
      updated[draft.keys.body] = values.body;
    } else if (values.kind === "email" && draft.values.kind === "email") {
      const toFormat = draft.formats?.to ?? "single";
      if (
        draft.keys.extraTo
          ? !matchesOriginalSplitTo(original, draft.keys.to, draft.keys.extraTo, draft.values.to)
          : !matchesOriginalRecipients(original, draft.keys.to, draft.values.to, toFormat, true)
      )
        return undefined;
      if (draft.keys.subject && original[draft.keys.subject] !== draft.values.subject)
        return undefined;
      const bodyWasOmitted = !Object.hasOwn(original, draft.keys.body);
      if (
        bodyWasOmitted ? draft.values.body !== "" : original[draft.keys.body] !== draft.values.body
      )
        return undefined;
      if (draft.keys.from && original[draft.keys.from] !== draft.from) return undefined;
      const ccFormat = draft.formats?.cc ?? "array";
      if (
        draft.keys.cc &&
        !matchesOriginalRecipients(original, draft.keys.cc, draft.values.cc, ccFormat, false)
      )
        return undefined;
      const bccFormat = draft.formats?.bcc ?? "array";
      if (
        draft.keys.bcc &&
        !matchesOriginalRecipients(original, draft.keys.bcc, draft.values.bcc, bccFormat, false)
      )
        return undefined;

      if (draft.keys.extraTo) {
        const recipients = parseEmailRecipients(values.to, { max: MAX_EMAIL_DRAFT_RECIPIENTS });
        if (!recipients || recipients.length === 0) return undefined;
        updated[draft.keys.to] = recipients[0]!;
        const originalExtra = original[draft.keys.extraTo];
        if (recipients.length > 1) {
          updated[draft.keys.extraTo] = recipients.slice(1);
        } else if (Array.isArray(originalExtra) && originalExtra.length === 0) {
          updated[draft.keys.extraTo] = [];
        } else {
          delete updated[draft.keys.extraTo];
        }
      } else {
        applyEmailRecipients(updated, original, draft.keys.to, values.to, toFormat);
      }
      if (draft.keys.subject) updated[draft.keys.subject] = values.subject;
      if (bodyWasOmitted && values.body === "") delete updated[draft.keys.body];
      else updated[draft.keys.body] = values.body;
      if (draft.keys.cc)
        applyEmailRecipients(updated, original, draft.keys.cc, values.cc, ccFormat);
      if (draft.keys.bcc)
        applyEmailRecipients(updated, original, draft.keys.bcc, values.bcc, bccFormat);
    } else {
      return undefined;
    }

    return batch && entry
      ? { ...args, [batch.items]: [{ ...entry.item, [batch.arguments]: updated }] }
      : updated;
  };
  const column = { table: "external_effects", column: "request", id: effect.id };
  if (!Array.isArray(effect.request)) {
    const args = readJsonColumn(JsonObject, effect.request, column, "reject");
    const request = edit(args);
    return request ? { values, request } : undefined;
  }
  const bound = BoundRequest.safeParse(effect.request);
  if (bound.success) {
    const [marker, tag, payload] = bound.data;
    const args = edit(payload.args);
    return args ? { values, request: [marker, tag, { ...payload, args }] } : undefined;
  }
  const [marker, tool, wrapper, ...route] = readJsonColumn(
    CatalogRequest,
    effect.request,
    column,
    "reject",
  );
  const args = edit(wrapper.arguments);
  return args
    ? { values, request: [marker, tool, { ...wrapper, arguments: args }, ...route] }
    : undefined;
}

export interface SaveOutgoingDraftInput {
  spaceId: string;
  threadId: string;
  runId: string;
  messageId: string;
  userId: string;
  values: OutgoingDraftValues;
}

/**
 * Persists edits to a pending outgoing draft card and its intended external effect without
 * approving or resuming the run, so edits survive reloads and sync across devices.
 */
export async function saveOutgoingDraft(
  prisma: PrismaClient,
  input: SaveOutgoingDraftInput,
): Promise<{
  threadId: string;
  seq: number;
  values: OutgoingDraftValues;
  revision: number;
} | null> {
  // Unwrapping space keys can wait on the key manager; keep that wait outside the transaction.
  await contentEncryptionOf(prisma)?.ring.all(input.spaceId);
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR UPDATE`;
    const run = await tx.run.findFirst({
      where: {
        id: input.runId,
        spaceId: input.spaceId,
        OR: [
          { threadId: input.threadId },
          {
            trigger: BACKGROUND_HELPER_TRIGGER,
            sourceMessage: { threadId: input.threadId, thread: { spaceId: input.spaceId } },
          },
        ],
        status: "waiting_input",
      },
      select: { botId: true, userId: true },
    });
    if (!run || run.userId !== input.userId) return null;
    const message = await tx.message.findFirst({
      where: {
        id: input.messageId,
        threadId: input.threadId,
        runId: input.runId,
        role: "bot",
      },
    });
    const found = message ? pendingAskIn(message) : undefined;
    if (!message || !found) return null;
    const { entry: pendingAskEntry, ask: pendingAsk } = found;
    if (!isApprovalAskBlock(pendingAsk) || !pendingAsk.outgoingDraft) return null;
    const approvalEffect = await tx.externalEffect.findFirst({
      where: {
        id: pendingAsk.approvalEffectId,
        spaceId: input.spaceId,
        runId: input.runId,
        status: "intended",
      },
      select: { id: true, request: true },
    });
    if (!approvalEffect) return null;
    const editedDraft = editOutgoingDraft(
      approvalEffect,
      pendingAsk.outgoingDraft,
      outgoingDraftAnswer(input.values),
    );
    if (!editedDraft) return null;
    const updatedEffect = await tx.externalEffect.updateMany({
      where: { id: approvalEffect.id, status: "intended" },
      data: { request: editedDraft.request as Prisma.InputJsonValue },
    });
    if (updatedEffect.count !== 1) return null;
    const nextRevision = (pendingAsk.outgoingDraft.revision ?? 0) + 1;
    const edited = changeMessageBlocks(message, (block) =>
      block === pendingAskEntry && pendingAsk.outgoingDraft
        ? {
            ...block,
            outgoingDraft: {
              ...pendingAsk.outgoingDraft,
              values: editedDraft.values,
              revision: nextRevision,
            },
          }
        : block,
    );
    if (!edited) return null;
    await tx.message.update({ where: { id: message.id }, data: { blocks: edited.stored } });
    const updated = await appendEventInTransaction(tx, {
      spaceId: input.spaceId,
      threadId: input.threadId,
      botId: run.botId,
      type: "thread.message.updated",
      runId: input.runId,
      payload: { messageId: message.id, role: "bot", blocks: edited.blocks },
    });
    return {
      threadId: updated.threadId,
      seq: updated.seq,
      values: editedDraft.values,
      revision: nextRevision,
    };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}
