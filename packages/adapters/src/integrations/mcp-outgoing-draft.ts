import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { OutgoingDraftDescriptor } from "@rakazo/adapter-kit";

const EMAIL_TOOL_PATTERN = /(?:^|_)(?:send|reply(?:_to)?)_(?:e?mail|gmail_message)$/;
const CHAT_TOOL_PATTERN = /(?:^|_)(?:slack|discord|teams)_(?:send|post)_message$/;
const MAIL_SERVER_PATTERN = /\b(gmail|outlook|mail|email|resend|fastmail|postmark)\b/;
const CHAT_SERVER_PATTERN = /\b(slack|discord|teams)\b/;

const EMAIL_TO_KEYS = [
  "to",
  "to_email",
  "toEmail",
  "recipient_email",
  "recipientEmail",
  "recipient",
  "recipients",
];
const EMAIL_BODY_KEYS = ["body", "text", "message_body", "messageBody", "content"];
const EMAIL_EMPTY_ARRAY_DEFAULTS = ["cc", "bcc", "attachments"];
const EMAIL_PRESERVED_KEYS = [
  "replyThreadId",
  "replyToMessageId",
  "thread_id",
  "threadId",
  "in_reply_to",
  "inReplyTo",
  "includeSignature",
];

const CHAT_TO_KEYS = ["channel_id", "channelId", "channel"];
const CHAT_BODY_KEYS = ["text", "message", "body", "content"];
const CHAT_PRESERVED_KEYS = ["thread_ts", "threadTs"];

const REPLY_TOOL_PATTERN = /^(?:reply|(?:send|post)_(?:.*_)?(?:reply|message|comment))(?:_|$)/;
const NOT_ONE_REPLY_PATTERN =
  /(?:^|_)(?:batch|bulk|campaign|invite|mime|otp|raw|reset|template|test|verification|verify|webhook)(?:_|$)/;
const REPLY_TO_KEYS = [
  "to",
  "recipient",
  "channel",
  "channel_id",
  "conversation_id",
  "thread_id",
  "review_key",
  "review_id",
  "request_id",
  "ticket_id",
  "target",
  "target_id",
];
const REPLY_BODY_KEYS = ["text", "body", "reply", "content", "message", "comment"];

function normalizeToolName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replaceAll("-", "_")
    .toLowerCase();
}

function schemaProperties(schema: unknown): Record<string, Record<string, unknown>> | undefined {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return undefined;
  const props = (schema as { properties?: unknown }).properties;
  if (!props || typeof props !== "object" || Array.isArray(props)) return undefined;
  return props as Record<string, Record<string, unknown>>;
}

function isStringSchema(prop: unknown): boolean {
  if (!prop || typeof prop !== "object" || Array.isArray(prop)) return false;
  const record = prop as Record<string, unknown>;
  if (record.type === "string") return true;
  if (Array.isArray(record.type) && record.type.includes("string")) return true;
  const variants = Array.isArray(record.anyOf)
    ? record.anyOf
    : Array.isArray(record.oneOf)
      ? record.oneOf
      : undefined;
  return Boolean(variants?.some(isStringSchema));
}

function isStringArraySchema(prop: unknown): boolean {
  if (!prop || typeof prop !== "object" || Array.isArray(prop)) return false;
  const record = prop as Record<string, unknown>;
  if (record.type === "array" && isStringSchema(record.items)) return true;
  const variants = Array.isArray(record.anyOf)
    ? record.anyOf
    : Array.isArray(record.oneOf)
      ? record.oneOf
      : undefined;
  return Boolean(variants?.some(isStringArraySchema));
}

function isStringOrStringArraySchema(prop: unknown): boolean {
  return isStringSchema(prop) || isStringArraySchema(prop);
}

function pickKey(
  props: Record<string, Record<string, unknown>>,
  candidates: readonly string[],
  matches: (prop: unknown) => boolean,
): string | undefined {
  return candidates.find((key) => Object.hasOwn(props, key) && matches(props[key]));
}

function parsedHost(endpoint?: string | null): string | undefined {
  if (!endpoint || !URL.canParse(endpoint)) return undefined;
  return new URL(endpoint).hostname.toLowerCase();
}

function sourceLabel(
  kind: "email" | "message",
  host: string | undefined,
  normalizedName: string,
  options?: { peer?: string; serverName?: string },
): string {
  if (host === "gmailmcp.googleapis.com") return "Gmail";
  if (host === "mcp.slack.com") return "Slack";
  const serverName = options?.serverName?.trim();
  if (serverName) return serverName.slice(0, 80);
  const hints = `${normalizedName} ${options?.peer ?? ""} ${host ?? ""}`.toLowerCase();
  if (hints.includes("gmail")) return "Gmail";
  if (hints.includes("outlook")) return "Outlook";
  if (hints.includes("slack")) return "Slack";
  if (hints.includes("resend")) return "Resend";
  if (hints.includes("fastmail")) return "Fastmail";
  if (hints.includes("discord")) return "Discord";
  if (hints.includes("teams")) return "Teams";
  return kind === "email" ? "Email" : "Message";
}

/** Text a person can freely rewrite: anything stricter than a length would refuse some edits. */
function isFreeText(prop: unknown): boolean {
  return (
    isStringSchema(prop) &&
    !["enum", "const", "pattern", "format", "anyOf", "oneOf", "allOf", "not"].some((rule) =>
      Object.hasOwn(prop as object, rule),
    )
  );
}

/**
 * A reply tool on any MCP server, such as one answering store reviews or player feedback: it takes
 * one target and one body, and nothing else is required. A target that is an id stays fixed.
 */
function replyDraft(
  tool: Tool,
  props: Record<string, Record<string, unknown>>,
  serverName?: string,
): OutgoingDraftDescriptor | undefined {
  const name = normalizeToolName(tool.name);
  if (!REPLY_TOOL_PATTERN.test(name) || NOT_ONE_REPLY_PATTERN.test(name)) return undefined;
  const named = (candidates: readonly string[], matches: (prop: unknown) => boolean) =>
    candidates
      .map((candidate) => Object.keys(props).find((key) => normalizeToolName(key) === candidate))
      .find((key) => key !== undefined && matches(props[key]));
  const to = named(REPLY_TO_KEYS, isStringSchema);
  const body = named(REPLY_BODY_KEYS, isFreeText);
  if (!to || !body) return undefined;
  if (tool.inputSchema.required?.some((key) => key !== to && key !== body)) return undefined;
  const { maxLength } = props[body]!;
  const source = tool.annotations?.title?.trim() || serverName?.trim() || "Message";
  return {
    kind: "message",
    source: source.slice(0, 80),
    keys: { to, body },
    ...(props[to]!.readOnly === true || /(?:id|key)$/i.test(to) ? { lockedRecipient: true } : {}),
    ...(typeof maxLength === "number" && maxLength <= 16_000 ? { maxBodyLength: maxLength } : {}),
  };
}

/**
 * Infer an editable outgoing-draft descriptor for standard email and chat MCP tools (such as
 * Google's Gmail MCP, Outlook/Pipedream MCP, Slack MCP, Resend MCP, and self-hosted email MCPs).
 */
export function mcpOutgoingDraft(
  tool: Tool,
  endpoint?: string | null,
  options?: { peer?: string; serverName?: string },
): OutgoingDraftDescriptor | undefined {
  if (tool.annotations?.readOnlyHint === true) return undefined;
  const props = schemaProperties(tool.inputSchema);
  if (!props) return undefined;
  const normalized = normalizeToolName(tool.name);
  const host = parsedHost(endpoint);
  const contextHints =
    `${options?.serverName ?? ""} ${options?.peer ?? ""} ${host ?? ""}`.toLowerCase();

  const isGmailHost = host === "gmailmcp.googleapis.com";
  const isMailServer = isGmailHost || MAIL_SERVER_PATTERN.test(contextHints);
  if (
    EMAIL_TOOL_PATTERN.test(normalized) ||
    (isMailServer && (normalized === "send_message" || normalized === "send"))
  ) {
    const to = pickKey(props, EMAIL_TO_KEYS, isStringOrStringArraySchema);
    const subject = pickKey(props, ["subject"], isStringSchema);
    const body = pickKey(props, EMAIL_BODY_KEYS, isStringSchema);
    if (!to || !subject || !body) return undefined;
    const cc = pickKey(props, ["cc"], isStringOrStringArraySchema);
    const bcc = pickKey(props, ["bcc"], isStringOrStringArraySchema);

    const defaults: Record<string, string | boolean | readonly []> = {};
    for (const key of EMAIL_EMPTY_ARRAY_DEFAULTS) {
      if (key === cc || key === bcc) continue;
      if (Object.hasOwn(props, key)) defaults[key] = [];
    }
    if (Object.hasOwn(props, "is_html")) defaults.is_html = false;
    if (Object.hasOwn(props, "isHtml")) defaults.isHtml = false;
    if (Object.hasOwn(props, "user_id")) defaults.user_id = "me";
    if (Object.hasOwn(props, "userId")) defaults.userId = "me";

    const preservedKeys = EMAIL_PRESERVED_KEYS.filter((key) => Object.hasOwn(props, key));

    return {
      kind: "email",
      source: sourceLabel("email", host, normalized, options),
      keys: {
        to,
        ...(cc ? { cc } : {}),
        ...(bcc ? { bcc } : {}),
        subject,
        body,
      },
      ...(!isStringArraySchema(props[to]) ? { singleRecipient: true as const } : {}),
      ...(Object.keys(defaults).length ? { defaults } : {}),
      ...(preservedKeys.length ? { preservedKeys } : {}),
    };
  }

  const isChatServer = host === "mcp.slack.com" || CHAT_SERVER_PATTERN.test(contextHints);
  if (
    CHAT_TOOL_PATTERN.test(normalized) ||
    (isChatServer && (normalized === "send_message" || normalized === "post_message"))
  ) {
    const to = pickKey(props, CHAT_TO_KEYS, isStringSchema);
    const body = pickKey(props, CHAT_BODY_KEYS, isStringSchema);
    if (!to || !body) return undefined;
    const preservedKeys = CHAT_PRESERVED_KEYS.filter((key) => Object.hasOwn(props, key));
    return {
      kind: "message",
      source: sourceLabel("message", host, normalized, options),
      keys: { to, body },
      ...(preservedKeys.length ? { preservedKeys } : {}),
    };
  }

  return replyDraft(tool, props, options?.serverName);
}
