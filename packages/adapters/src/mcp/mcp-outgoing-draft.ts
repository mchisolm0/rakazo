import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type {
  ConnectorTool,
  OutgoingDraftDescriptor,
  OutgoingDraftRecipientFormat,
} from "@rakazo/adapter-kit";
import { MAX_EMAIL_DRAFT_RECIPIENTS } from "@rakazo/contracts";
import { composioMcpToolFields } from "../providers/integration/composio/composio-batch.js";

const ARGUMENT_KEY = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

const EXCLUDED_NAME_TOKENS = new Set([
  "batch",
  "bulk",
  "campaign",
  "invite",
  "mime",
  "otp",
  "raw",
  "reset",
  "template",
  "test",
  "verification",
  "verify",
  "webhook",
]);

const TO_CANDIDATES = [
  "to",
  "recipientemail",
  "recipient",
  "recipients",
  "toemail",
  "toemails",
  "toaddresses",
];
const SUBJECT_CANDIDATES = ["subject"];
const BODY_CANDIDATES = ["textbody", "text", "body", "plaintext", "content", "message"];
const CC_CANDIDATES = ["cc", "ccemails", "ccaddresses"];
const BCC_CANDIDATES = ["bcc", "bccemails", "bccaddresses"];
const FROM_CANDIDATES = ["from", "fromemail", "fromaddress", "sender"];
const PLAIN_TEXT_HTML_FLAGS = ["ishtml", "includesignature"];
const MESSAGE_TO_CANDIDATES = [
  "to",
  "recipient",
  "channel",
  "channelid",
  "conversationid",
  "threadid",
  "reviewkey",
  "reviewid",
  "requestid",
  "ticketid",
  "target",
  "targetid",
];
const MESSAGE_BODY_CANDIDATES = [
  "textbody",
  "text",
  "body",
  "reply",
  "plaintext",
  "content",
  "message",
  "comment",
];
const READ_ONLY_TARGET_KEY = /(?:id|key)$/i;
const EXCLUDED_MESSAGE_VERBS = new Set([
  "archive",
  "ban",
  "block",
  "cancel",
  "check",
  "clear",
  "count",
  "delete",
  "dismiss",
  "fetch",
  "find",
  "flag",
  "get",
  "hide",
  "list",
  "mark",
  "mute",
  "pin",
  "react",
  "read",
  "remove",
  "report",
  "search",
  "status",
  "unpin",
  "unsend",
  "destroy",
]);

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizeKey(key: string): string {
  return key.replace(/[_-]/g, "").toLowerCase();
}

function nameTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function isSendEmailToolName(name: string, title?: string): boolean {
  const tokens = nameTokens(name);
  if (tokens.some((token) => EXCLUDED_NAME_TOKENS.has(token))) return false;
  if (tokens.includes("send") && (tokens.includes("email") || tokens.includes("mail"))) return true;
  if (!title) return false;
  const titleTokens = nameTokens(title);
  if (titleTokens.some((token) => EXCLUDED_NAME_TOKENS.has(token))) return false;
  return (
    tokens.includes("send") &&
    titleTokens.includes("send") &&
    (titleTokens.includes("email") || titleTokens.includes("mail"))
  );
}

const RECIPIENT_ITEM_STRING_OPTIONS = {
  maxAllowedLength: 254,
  allowMinLengthOne: true,
  allowEmailFormat: true,
} as const;

function schemaBranches(schema: Record<string, unknown>): Record<string, unknown>[] {
  if (schema.anyOf !== undefined && schema.oneOf !== undefined) return [];
  const union = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : undefined;
  if (!union) return [schema];
  return union
    .map(asObject)
    .filter((branch): branch is Record<string, unknown> =>
      Boolean(branch && branch.type !== "null"),
    );
}

function isStringBranch(schema: Record<string, unknown>): boolean {
  if (schema.type === "string") return true;
  if (Array.isArray(schema.type)) {
    const nonNull = schema.type.filter((type) => type !== "null");
    return nonNull.length === 1 && nonNull[0] === "string";
  }
  return false;
}

function hasTightStringConstraints(
  schema: Record<string, unknown>,
  options: {
    maxAllowedLength: number;
    allowMinLengthOne?: boolean;
    allowEmailFormat?: boolean;
    disallowUnions?: boolean;
  },
): boolean {
  if (
    schema.enum !== undefined ||
    schema.const !== undefined ||
    schema.pattern !== undefined ||
    schema.allOf !== undefined ||
    schema.not !== undefined
  )
    return true;
  if (options.disallowUnions && (schema.anyOf !== undefined || schema.oneOf !== undefined))
    return true;
  if (typeof schema.format === "string" && !(options.allowEmailFormat && schema.format === "email"))
    return true;
  if (typeof schema.minLength === "number") {
    const allowedMin = options.allowMinLengthOne ? 1 : 0;
    if (schema.minLength > allowedMin) return true;
  }
  if (typeof schema.maxLength === "number" && schema.maxLength < options.maxAllowedLength)
    return true;
  return false;
}

function hasTightArrayConstraints(
  schema: Record<string, unknown>,
  options?: { disallowUnions?: boolean },
): boolean {
  if (
    schema.enum !== undefined ||
    schema.const !== undefined ||
    schema.allOf !== undefined ||
    schema.not !== undefined ||
    schema.contains !== undefined ||
    schema.prefixItems !== undefined ||
    schema.additionalItems === false
  )
    return true;
  if (options?.disallowUnions && (schema.anyOf !== undefined || schema.oneOf !== undefined))
    return true;
  if (typeof schema.minItems === "number" && schema.minItems > 1) return true;
  if (typeof schema.maxItems === "number" && schema.maxItems < MAX_EMAIL_DRAFT_RECIPIENTS)
    return true;
  if (schema.uniqueItems === true) return true;
  if (schema.items !== undefined) {
    if (Array.isArray(schema.items) || schema.items === false) return true;
    if (schema.items !== true) {
      const items = asObject(schema.items);
      if (!items) return true;
      if (items.type !== undefined && !isStringBranch(items)) return true;
      if (
        hasTightStringConstraints(items, {
          ...RECIPIENT_ITEM_STRING_OPTIONS,
          disallowUnions: true,
        })
      )
        return true;
    }
  }
  return false;
}

function isStringArrayBranch(schema: Record<string, unknown>, disallowUnions = false): boolean {
  const isArray =
    schema.type === "array" ||
    (Array.isArray(schema.type) &&
      schema.type.filter((type) => type !== "null").every((type) => type === "array") &&
      schema.type.includes("array"));
  if (!isArray) return false;
  if (hasTightArrayConstraints(schema, { disallowUnions })) return false;
  const items = asObject(schema.items);
  return Boolean(items && isStringBranch(items));
}

function isBooleanSchema(schema: unknown): boolean {
  const obj = asObject(schema);
  if (!obj) return false;
  const branches = schemaBranches(obj);
  return (
    branches.length > 0 &&
    branches.every(
      (branch) =>
        branch.type === "boolean" ||
        (Array.isArray(branch.type) &&
          branch.type.filter((type) => type !== "null").every((type) => type === "boolean") &&
          branch.type.includes("boolean")),
    )
  );
}

function isStringSchema(
  schema: unknown,
  options?: { maxAllowedLength: number; allowMinLengthOne?: boolean; allowEmailFormat?: boolean },
): boolean {
  const obj = asObject(schema);
  if (!obj) return false;
  if (options && hasTightStringConstraints(obj, options)) return false;
  const branches = schemaBranches(obj);
  return (
    branches.length > 0 &&
    branches.every(
      (branch) =>
        isStringBranch(branch) &&
        (!options ||
          !hasTightStringConstraints(branch, { ...options, disallowUnions: branch !== obj })),
    )
  );
}

function recipientSchemaFormat(
  schema: unknown,
  defaultStringFormat: "single" | "comma",
  allowMinLengthOne: boolean,
): OutgoingDraftRecipientFormat | undefined {
  const obj = asObject(schema);
  if (!obj) return undefined;
  const stringOptions = (format: "single" | "comma", disallowUnions = false) => ({
    maxAllowedLength: format === "single" ? 254 : 256 * MAX_EMAIL_DRAFT_RECIPIENTS,
    allowMinLengthOne,
    allowEmailFormat: format === "single",
    disallowUnions,
  });
  if (Array.isArray(obj.type)) {
    const nonNull = obj.type.filter((type) => type !== "null");
    const items = asObject(obj.items);
    if (
      nonNull.length === 2 &&
      nonNull.includes("string") &&
      nonNull.includes("array") &&
      isStringArrayBranch({ ...obj, type: "array", items }, true) &&
      !hasTightStringConstraints(obj, stringOptions("single", true))
    )
      return "string_or_array";
  }
  const branches = schemaBranches(obj);
  if (branches.length === 0) return undefined;
  let hasString = false;
  let hasArray = false;
  for (const branch of branches) {
    if (isStringBranch(branch)) hasString = true;
    else if (isStringArrayBranch(branch, branch !== obj)) hasArray = true;
    else return undefined;
  }
  if (hasString && hasArray) {
    if (
      hasTightArrayConstraints(obj) ||
      hasTightStringConstraints(obj, stringOptions("single")) ||
      branches.some(
        (branch) =>
          isStringBranch(branch) &&
          hasTightStringConstraints(branch, stringOptions("single", branch !== obj)),
      )
    )
      return undefined;
    return "string_or_array";
  }
  if (hasArray) return hasTightArrayConstraints(obj) ? undefined : "array";
  const resolved =
    obj.format === "email"
      ? "single"
      : typeof obj.description === "string" &&
          /\b(comma|multiple|list|separated)\b/i.test(obj.description)
        ? "comma"
        : defaultStringFormat;
  if (
    hasTightStringConstraints(obj, stringOptions(resolved)) ||
    branches.some((branch) =>
      hasTightStringConstraints(branch, stringOptions(resolved, branch !== obj)),
    )
  )
    return undefined;
  return resolved;
}

function findProperty(
  properties: Record<string, unknown>,
  candidates: readonly string[],
  used: Set<string>,
): { key: string; schema: unknown } | undefined {
  const entries = Object.entries(properties).filter(
    ([key]) => !used.has(key) && key.length <= 64 && ARGUMENT_KEY.test(key),
  );
  for (const candidate of candidates) {
    const match = entries.find(([key]) => normalizeKey(key) === candidate);
    if (match) return { key: match[0], schema: match[1] };
  }
  return undefined;
}

/**
 * Infers an editable email draft descriptor for an MCP email-send tool from its name and JSON
 * schema so standard mail MCP servers (Fastmail JMAP, IMAP/SMTP, etc.) use the same inline draft
 * review card as Composio Gmail.
 */
export function inferMcpEmailOutgoingDraft(
  tool: Pick<Tool, "name" | "inputSchema" | "annotations">,
  sourceName?: string,
): OutgoingDraftDescriptor | undefined {
  if (tool.annotations?.readOnlyHint === true) return undefined;
  if (!isSendEmailToolName(tool.name, tool.annotations?.title)) return undefined;
  const schema = asObject(tool.inputSchema);
  if (!schema || (schema.type !== undefined && schema.type !== "object")) return undefined;
  const properties = asObject(schema.properties);
  if (!properties) return undefined;

  const used = new Set<string>();
  const toProp = findProperty(properties, TO_CANDIDATES, used);
  if (!toProp) return undefined;
  const toFormat = recipientSchemaFormat(toProp.schema, "single", true);
  if (!toFormat) return undefined;
  used.add(toProp.key);

  const subjectProp = findProperty(properties, SUBJECT_CANDIDATES, used);
  if (!subjectProp || !isStringSchema(subjectProp.schema, { maxAllowedLength: 998 }))
    return undefined;
  used.add(subjectProp.key);

  const bodyProp = findProperty(properties, BODY_CANDIDATES, used);
  if (!bodyProp || !isStringSchema(bodyProp.schema, { maxAllowedLength: 16_000 })) return undefined;
  used.add(bodyProp.key);

  const ccProp = findProperty(properties, CC_CANDIDATES, used);
  const ccFormat = ccProp ? recipientSchemaFormat(ccProp.schema, "comma", false) : undefined;
  if (ccProp && ccFormat) used.add(ccProp.key);

  const bccProp = findProperty(properties, BCC_CANDIDATES, used);
  const bccFormat = bccProp ? recipientSchemaFormat(bccProp.schema, "comma", false) : undefined;
  if (bccProp && bccFormat) used.add(bccProp.key);

  const fromProp = findProperty(properties, FROM_CANDIDATES, used);
  const fromValid = Boolean(fromProp && isStringSchema(fromProp.schema));
  if (fromProp && fromValid) used.add(fromProp.key);

  const requiredAllowed = new Set([
    toProp.key,
    subjectProp.key,
    bodyProp.key,
    ...(fromProp && fromValid ? [fromProp.key] : []),
  ]);
  const required = Array.isArray(schema.required)
    ? schema.required.filter((item): item is string => typeof item === "string")
    : [];
  if (required.some((key) => !requiredAllowed.has(key))) return undefined;

  const defaults: Record<string, boolean> = {};
  for (const flag of PLAIN_TEXT_HTML_FLAGS) {
    const prop = findProperty(properties, [flag], used);
    if (prop && isBooleanSchema(prop.schema)) defaults[prop.key] = false;
  }

  const source = sourceName?.trim().slice(0, 80) || "Mail";
  return {
    kind: "email",
    source,
    keys: {
      to: toProp.key,
      subject: subjectProp.key,
      body: bodyProp.key,
      ...(ccProp && ccFormat ? { cc: ccProp.key } : {}),
      ...(bccProp && bccFormat ? { bcc: bccProp.key } : {}),
      ...(fromProp && fromValid ? { from: fromProp.key } : {}),
    },
    formats: {
      to: toFormat,
      ...(ccFormat ? { cc: ccFormat } : {}),
      ...(bccFormat ? { bcc: bccFormat } : {}),
    },
    ...(Object.keys(defaults).length > 0 ? { defaults } : {}),
  };
}

function isSendMessageToolName(name: string, title?: string): boolean {
  const tokens = nameTokens(name);
  if (tokens.length === 0) return false;
  if (tokens.some((token) => EXCLUDED_NAME_TOKENS.has(token) || EXCLUDED_MESSAGE_VERBS.has(token)))
    return false;
  const verb = tokens[0];
  if (verb === "reply") return true;
  if (
    (verb === "send" || verb === "post") &&
    (tokens.includes("reply") || tokens.includes("message") || tokens.includes("comment"))
  )
    return true;
  if (!title) return false;
  const titleTokens = nameTokens(title);
  if (
    titleTokens.some(
      (token) => EXCLUDED_NAME_TOKENS.has(token) || EXCLUDED_MESSAGE_VERBS.has(token),
    )
  )
    return false;
  return (
    (verb === "send" || verb === "post") &&
    (titleTokens.includes("reply") ||
      titleTokens.includes("message") ||
      titleTokens.includes("comment"))
  );
}

function messageBodySchemaMaxLength(
  schema: unknown,
): { ok: true; maxLength?: number } | { ok: false } {
  const obj = asObject(schema);
  if (!obj) return { ok: false };
  const inspectBranch = (
    branch: Record<string, unknown>,
    disallowUnions: boolean,
  ): { ok: true; maxLength?: number } | { ok: false } => {
    if (
      branch.enum !== undefined ||
      branch.const !== undefined ||
      branch.pattern !== undefined ||
      branch.allOf !== undefined ||
      branch.not !== undefined ||
      typeof branch.format === "string"
    )
      return { ok: false };
    if (disallowUnions && (branch.anyOf !== undefined || branch.oneOf !== undefined))
      return { ok: false };
    if (typeof branch.minLength === "number" && branch.minLength > 1) return { ok: false };
    let maxLength: number | undefined;
    if (branch.maxLength !== undefined) {
      if (
        typeof branch.maxLength !== "number" ||
        !Number.isInteger(branch.maxLength) ||
        branch.maxLength < 1
      )
        return { ok: false };
      if (branch.maxLength <= 16_000) maxLength = branch.maxLength;
    }
    return { ok: true, maxLength };
  };
  const root = inspectBranch(obj, false);
  if (!root.ok) return { ok: false };
  const branches = schemaBranches(obj);
  if (branches.length !== 1) return { ok: false };
  const branch = branches[0]!;
  if (!isStringBranch(branch)) return { ok: false };
  const checked = inspectBranch(branch, branch !== obj);
  if (!checked.ok) return { ok: false };
  const resolvedMax =
    root.maxLength !== undefined && checked.maxLength !== undefined
      ? Math.min(root.maxLength, checked.maxLength)
      : (checked.maxLength ?? root.maxLength);
  return { ok: true, ...(resolvedMax !== undefined ? { maxLength: resolvedMax } : {}) };
}

/**
 * Infers an editable message/reply draft descriptor for an MCP message-send or reply tool from
 * its name and JSON schema so custom reply MCP servers (store reviews, support feedback, chat
 * bridges) reuse the inline OutgoingDraftCard with target locking and length caps.
 */
export function inferMcpMessageOutgoingDraft(
  tool: Pick<Tool, "name" | "inputSchema" | "annotations">,
  sourceName?: string,
): OutgoingDraftDescriptor | undefined {
  if (tool.annotations?.readOnlyHint === true) return undefined;
  if (isSendEmailToolName(tool.name, tool.annotations?.title)) return undefined;
  if (!isSendMessageToolName(tool.name, tool.annotations?.title)) return undefined;
  const schema = asObject(tool.inputSchema);
  if (!schema || (schema.type !== undefined && schema.type !== "object")) return undefined;
  const properties = asObject(schema.properties);
  if (!properties) return undefined;

  const used = new Set<string>();
  const toProp = findProperty(properties, MESSAGE_TO_CANDIDATES, used);
  if (!toProp || !isStringSchema(toProp.schema, { maxAllowedLength: 254, allowMinLengthOne: true }))
    return undefined;
  used.add(toProp.key);

  const bodyProp = findProperty(properties, MESSAGE_BODY_CANDIDATES, used);
  if (!bodyProp) return undefined;
  const bodyCheck = messageBodySchemaMaxLength(bodyProp.schema);
  if (!bodyCheck.ok) return undefined;
  used.add(bodyProp.key);

  const requiredAllowed = new Set([toProp.key, bodyProp.key]);
  const required = Array.isArray(schema.required)
    ? schema.required.filter((item): item is string => typeof item === "string")
    : [];
  if (required.some((key) => !requiredAllowed.has(key))) return undefined;

  const toSchema = asObject(toProp.schema);
  const toReadOnly = toSchema?.readOnly === true || READ_ONLY_TARGET_KEY.test(toProp.key);
  const source =
    tool.annotations?.title?.trim().slice(0, 80) || sourceName?.trim().slice(0, 80) || "Message";
  return {
    kind: "message",
    source,
    keys: { to: toProp.key, body: bodyProp.key },
    ...(toReadOnly ? { toReadOnly: true } : {}),
    ...(bodyCheck.maxLength !== undefined ? { maxLength: bodyCheck.maxLength } : {}),
  };
}

/** The ConnectorTool fields every MCP server's tool maps the same way; name, description
 * and app routing differ by caller. */
export function mcpToolFields(
  tool: Tool,
  endpoint?: string | null,
  sourceName?: string,
): Pick<ConnectorTool, "inputSchema" | "readOnly" | "batch" | "outgoingDraft"> {
  const composio = composioMcpToolFields(tool.name, endpoint);
  const outgoingDraft =
    composio.outgoingDraft ??
    inferMcpEmailOutgoingDraft(tool, sourceName) ??
    inferMcpMessageOutgoingDraft(tool, sourceName);
  return {
    inputSchema: tool.inputSchema as Record<string, unknown>,
    readOnly: tool.annotations?.readOnlyHint,
    ...composio,
    ...(outgoingDraft ? { outgoingDraft } : {}),
  };
}
