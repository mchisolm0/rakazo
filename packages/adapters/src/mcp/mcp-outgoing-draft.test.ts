import { describe, expect, it } from "vitest";
import { inferMcpEmailOutgoingDraft } from "./mcp-outgoing-draft.js";

describe("inferMcpEmailOutgoingDraft", () => {
  it("infers an array-based email draft from a JMAP-style MCP tool", () => {
    const descriptor = inferMcpEmailOutgoingDraft(
      {
        name: "send_email",
        inputSchema: {
          type: "object",
          properties: {
            from: { type: "string" },
            to: { type: "array", items: { type: "string" } },
            cc: { type: "array", items: { type: "string" } },
            bcc: { type: "array", items: { type: "string" } },
            subject: { type: "string" },
            textBody: { type: "string" },
            htmlBody: { type: "string" },
          },
          required: ["to", "subject"],
        },
      },
      "Fastmail",
    );
    expect(descriptor).toEqual({
      kind: "email",
      source: "Fastmail",
      keys: {
        to: "to",
        subject: "subject",
        body: "textBody",
        cc: "cc",
        bcc: "bcc",
        from: "from",
      },
      formats: { to: "array", cc: "array", bcc: "array" },
    });
  });

  it("infers string, union, and plain-text boolean defaults from SMTP-style MCP tools", () => {
    const descriptor = inferMcpEmailOutgoingDraft(
      {
        name: "smtpSendMail",
        inputSchema: {
          type: "object",
          properties: {
            to: {
              anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
            },
            cc: { type: "string" },
            bcc: { type: "string", format: "email" },
            subject: { type: "string" },
            text: { type: "string" },
            sender: { type: "string" },
            isHtml: { type: "boolean" },
          },
          required: ["to", "subject", "text"],
        },
      },
      "Proton Mail",
    );
    expect(descriptor).toEqual({
      kind: "email",
      source: "Proton Mail",
      keys: {
        to: "to",
        subject: "subject",
        body: "text",
        cc: "cc",
        bcc: "bcc",
        from: "sender",
      },
      formats: { to: "string_or_array", cc: "comma", bcc: "single" },
      defaults: { isHtml: false },
    });
  });

  it("matches send_message when its title identifies an email send tool", () => {
    const descriptor = inferMcpEmailOutgoingDraft(
      {
        name: "send_message",
        annotations: { readOnlyHint: false, title: "Send email message" },
        inputSchema: {
          type: "object",
          properties: {
            to: { type: "array", items: { type: "string" } },
            cc: { type: "array", items: { type: "string" } },
            bcc: { type: "array", items: { type: "string" } },
            subject: { type: "string" },
            body: { type: "string" },
            htmlBody: { type: "string" },
            includeSignature: { type: "boolean" },
          },
        },
      },
      "Gmail",
    );
    expect(descriptor).toEqual({
      kind: "email",
      source: "Gmail",
      keys: { to: "to", subject: "subject", body: "body", cc: "cc", bcc: "bcc" },
      formats: { to: "array", cc: "array", bcc: "array" },
      defaults: { includeSignature: false },
    });
  });

  it("skips read-only, non-email, excluded, object-recipient, and unknown-required tools", () => {
    const baseSchema = {
      type: "object" as const,
      properties: {
        to: { type: "string" },
        subject: { type: "string" },
        body: { type: "string" },
      },
    };
    expect(
      inferMcpEmailOutgoingDraft({
        name: "send_email",
        annotations: { readOnlyHint: true },
        inputSchema: baseSchema,
      }),
    ).toBeUndefined();
    expect(
      inferMcpEmailOutgoingDraft({ name: "send_bulk_email", inputSchema: baseSchema }),
    ).toBeUndefined();
    expect(
      inferMcpEmailOutgoingDraft({ name: "create_email_draft", inputSchema: baseSchema }),
    ).toBeUndefined();
    expect(
      inferMcpEmailOutgoingDraft({
        name: "send_email",
        inputSchema: {
          type: "object",
          properties: {
            to: { type: "array", items: { type: "object" } },
            subject: { type: "string" },
            body: { type: "string" },
          },
        },
      }),
    ).toBeUndefined();
    expect(
      inferMcpEmailOutgoingDraft({
        name: "send_email",
        inputSchema: {
          type: "object",
          properties: {
            ...baseSchema.properties,
            accountId: { type: "string" },
          },
          required: ["to", "subject", "body", "accountId"],
        },
      }),
    ).toBeUndefined();
    expect(
      inferMcpEmailOutgoingDraft({
        name: "send_email",
        inputSchema: {
          type: "object",
          properties: {
            ...baseSchema.properties,
            cc: { type: "array", items: { type: "string" } },
          },
          required: ["to", "subject", "body", "cc"],
        },
      }),
    ).toBeUndefined();
    expect(
      inferMcpEmailOutgoingDraft({
        name: "send_email",
        inputSchema: {
          type: "object",
          properties: {
            to: { type: "array", items: { type: "string" }, maxItems: 1 },
            subject: { type: "string" },
            body: { type: "string" },
          },
        },
      }),
    ).toBeUndefined();
    expect(
      inferMcpEmailOutgoingDraft({
        name: "send_email",
        inputSchema: {
          type: "object",
          properties: {
            to: { type: "string" },
            subject: {
              anyOf: [{ type: "string" }, { type: "null" }],
              maxLength: 50,
            },
            body: { type: "string" },
          },
        },
      }),
    ).toBeUndefined();
    expect(
      inferMcpEmailOutgoingDraft({
        name: "send_email",
        inputSchema: {
          type: "object",
          properties: {
            to: {
              type: "array",
              items: { type: "string" },
              enum: [["allowed@example.test"]],
            },
            subject: { type: "string" },
            body: { type: "string" },
          },
        },
      }),
    ).toBeUndefined();
    expect(
      inferMcpEmailOutgoingDraft({
        name: "send_email",
        inputSchema: {
          type: "object",
          properties: {
            to: {
              anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
              items: { pattern: "^.+@corp\\.example\\.test$" },
            },
            subject: { type: "string" },
            body: { type: "string" },
          },
        },
      }),
    ).toBeUndefined();
  });
});
