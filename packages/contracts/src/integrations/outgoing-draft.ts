import { z } from "zod";

export const MAX_EMAIL_DRAFT_RECIPIENTS = 20;

const EmailAddress = z.email().max(254);

export function parseEmailRecipients(
  value: string,
  options?: { allowEmpty?: boolean; max?: number },
): string[] | undefined {
  const trimmed = value.trim();
  if (!trimmed) return options?.allowEmpty ? [] : undefined;
  const max = options?.max ?? MAX_EMAIL_DRAFT_RECIPIENTS;
  const parts = trimmed.split(",");
  if (parts.length > max) return undefined;
  const addresses: string[] = [];
  for (const part of parts) {
    const address = part.trim();
    if (!EmailAddress.safeParse(address).success) return undefined;
    addresses.push(address);
  }
  return addresses;
}

export function formatEmailRecipients(addresses: readonly string[]): string {
  return addresses.join(", ");
}

export const OutgoingDraftRecipientFormat = z.enum(["single", "comma", "array", "string_or_array"]);
export type OutgoingDraftRecipientFormat = z.infer<typeof OutgoingDraftRecipientFormat>;

const EmailRecipientList = z
  .string()
  .max(256 * MAX_EMAIL_DRAFT_RECIPIENTS)
  .refine((value) => parseEmailRecipients(value) !== undefined);

const OptionalEmailRecipientList = z
  .string()
  .max(256 * MAX_EMAIL_DRAFT_RECIPIENTS)
  .refine((value) => parseEmailRecipients(value, { allowEmpty: true }) !== undefined);

export const OutgoingDraftValues = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("email"),
      to: EmailRecipientList,
      subject: z
        .string()
        .max(998)
        .regex(/^[^\r\n]*$/),
      body: z.string().max(16_000),
      cc: OptionalEmailRecipientList.optional(),
      bcc: OptionalEmailRecipientList.optional(),
    })
    .refine(({ subject, body }) => subject.trim().length > 0 || body.trim().length > 0),
  z.strictObject({
    kind: z.literal("message"),
    // The connector owns its destination format. A review card takes one bounded, visible line.
    to: z.string().min(1).max(254).regex(/^\S+$/),
    body: z
      .string()
      .max(16_000)
      .refine((body) => body.trim().length > 0),
  }),
]);
export type OutgoingDraftValues = z.infer<typeof OutgoingDraftValues>;

const argumentKey = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/)
  .max(64);

export const OutgoingDraft = z.object({
  source: z.string().min(1).max(80),
  revision: z.number().int().nonnegative().optional(),
  from: z
    .string()
    .min(1)
    .max(254)
    .regex(/^[^\r\n]*$/)
    .optional(),
  toReadOnly: z.boolean().optional(),
  maxLength: z.number().int().min(1).max(16_000).optional(),
  values: OutgoingDraftValues,
  keys: z.object({
    to: argumentKey,
    extraTo: argumentKey.optional(),
    body: argumentKey,
    subject: argumentKey.optional(),
    from: argumentKey.optional(),
    cc: argumentKey.optional(),
    bcc: argumentKey.optional(),
  }),
  formats: z
    .object({
      to: OutgoingDraftRecipientFormat.optional(),
      cc: OutgoingDraftRecipientFormat.optional(),
      bcc: OutgoingDraftRecipientFormat.optional(),
    })
    .optional(),
  batch: z
    .object({
      items: argumentKey,
      action: argumentKey,
      arguments: argumentKey,
      operation: z.string().min(1).max(200),
    })
    .optional(),
});
export type OutgoingDraft = z.infer<typeof OutgoingDraft>;

export function validateOutgoingDraftEdit(
  draft: OutgoingDraft,
  values: OutgoingDraftValues,
): OutgoingDraftValues | undefined {
  const parsed = OutgoingDraftValues.safeParse(values);
  if (!parsed.success || parsed.data.kind !== draft.values.kind) return undefined;
  if (parsed.data.kind === "message") {
    if (draft.toReadOnly && parsed.data.to !== draft.values.to) return undefined;
    if (draft.maxLength !== undefined && parsed.data.body.length > draft.maxLength)
      return undefined;
    return parsed.data;
  }
  const toFormat = draft.formats?.to ?? "single";
  const toMax = draft.keys.extraTo || toFormat !== "single" ? MAX_EMAIL_DRAFT_RECIPIENTS : 1;
  const toList = parseEmailRecipients(parsed.data.to, { max: toMax });
  if (!toList) return undefined;
  if (!draft.keys.cc && parsed.data.cc !== undefined) return undefined;
  if (!draft.keys.bcc && parsed.data.bcc !== undefined) return undefined;
  const ccFormat = draft.formats?.cc ?? "array";
  const ccList =
    parsed.data.cc !== undefined
      ? parseEmailRecipients(parsed.data.cc, {
          allowEmpty: true,
          max: ccFormat === "single" ? 1 : MAX_EMAIL_DRAFT_RECIPIENTS,
        })
      : [];
  if (!ccList) return undefined;
  const bccFormat = draft.formats?.bcc ?? "array";
  const bccList =
    parsed.data.bcc !== undefined
      ? parseEmailRecipients(parsed.data.bcc, {
          allowEmpty: true,
          max: bccFormat === "single" ? 1 : MAX_EMAIL_DRAFT_RECIPIENTS,
        })
      : [];
  if (!bccList) return undefined;
  return {
    kind: "email",
    to: formatEmailRecipients(toList),
    subject: parsed.data.subject,
    body: parsed.data.body,
    ...(ccList.length > 0 ? { cc: formatEmailRecipients(ccList) } : {}),
    ...(bccList.length > 0 ? { bcc: formatEmailRecipients(bccList) } : {}),
  };
}

export function serializeDraftRecipients(
  value: string | undefined,
  format: OutgoingDraftRecipientFormat,
  preferArray = false,
): string | string[] | undefined {
  const list = parseEmailRecipients(value ?? "", {
    allowEmpty: true,
    max: format === "single" ? 1 : MAX_EMAIL_DRAFT_RECIPIENTS,
  });
  if (!list || list.length === 0) return undefined;
  if (format === "array") return list;
  if (format === "string_or_array") {
    return preferArray || list.length > 1 ? list : list[0];
  }
  return formatEmailRecipients(list);
}

/** Only a committed card replaces local edits with the server's reviewed values. */
export function outgoingDraftPresentation(
  card: { status?: "pending" | "answered"; answer?: string; expired?: true },
  stored: OutgoingDraftValues,
  edited: OutgoingDraftValues,
  canAnswer: boolean,
  submitted?: string,
) {
  const resolved = card.status === "answered" ? card.answer : undefined;
  const decision = resolved ?? submitted;
  const status = card.expired
    ? "expired"
    : decision === "deny"
      ? "discarded"
      : decision
        ? "approved"
        : canAnswer
          ? "pending"
          : "inactive";
  const shown = card.status === "answered" ? stored : edited;
  return { status, shown, isEmail: shown.kind === "email" };
}

export function outgoingDraftAnswer(values: OutgoingDraftValues): string {
  return JSON.stringify({ outgoingDraft: values });
}

export function outgoingDraftValuesEqual(a: OutgoingDraftValues, b: OutgoingDraftValues): boolean {
  if (a.kind !== b.kind || a.to !== b.to || a.body !== b.body) return false;
  if (a.kind === "message" || b.kind === "message") return a.kind === b.kind;
  return (
    a.subject === b.subject && (a.cc ?? "") === (b.cc ?? "") && (a.bcc ?? "") === (b.bcc ?? "")
  );
}

/** Merges a newer server revision into local edits field-by-field so untouched fields stay current. */
export function mergeOutgoingDraftValues(
  base: OutgoingDraftValues,
  local: OutgoingDraftValues,
  incoming: OutgoingDraftValues,
): OutgoingDraftValues {
  if (base.kind !== incoming.kind || local.kind !== incoming.kind) return incoming;
  if (incoming.kind === "message" || base.kind === "message" || local.kind === "message") {
    return {
      kind: "message",
      to: local.to === base.to ? incoming.to : local.to,
      body: local.body === base.body ? incoming.body : local.body,
    };
  }
  const cc = (local.cc ?? "") === (base.cc ?? "") ? incoming.cc : local.cc;
  const bcc = (local.bcc ?? "") === (base.bcc ?? "") ? incoming.bcc : local.bcc;
  return {
    kind: "email",
    to: local.to === base.to ? incoming.to : local.to,
    subject: local.subject === base.subject ? incoming.subject : local.subject,
    body: local.body === base.body ? incoming.body : local.body,
    ...(cc !== undefined ? { cc } : {}),
    ...(bcc !== undefined ? { bcc } : {}),
  };
}

export const CATALOG_APPROVAL_TOOL = "__rakazoCatalogTool";

export function draftBatchEntry(
  args: Record<string, unknown>,
  batch: NonNullable<OutgoingDraft["batch"]>,
) {
  const items = args[batch.items];
  if (!Array.isArray(items) || items.length !== 1) return undefined;
  const item = z.record(z.string(), z.unknown()).safeParse(items[0]).data;
  if (!item || item[batch.action] !== batch.operation) return undefined;
  const nested = z.record(z.string(), z.unknown()).safeParse(item[batch.arguments]).data;
  return nested ? { item, args: nested } : undefined;
}
