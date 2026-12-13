import type { OutgoingDraft } from "@rakazo/contracts";
import { CATALOG_APPROVAL_TOOL, outgoingDraftAnswer } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { editOutgoingDraft } from "./outgoing-draft.js";

const draft: OutgoingDraft = {
  source: "Mail",
  keys: { to: "recipient", subject: "subject", body: "body" },
  values: { kind: "email", to: "first@example.test", subject: "Review", body: "First draft" },
};
const args = { recipient: "first@example.test", subject: "Review", body: "First draft" };
const values = {
  kind: "email",
  to: "second@example.test",
  subject: "Revised",
  body: "Edited text",
} as const;
const edited = { recipient: values.to, subject: values.subject, body: values.body };
const route = { connectionId: "original-account", toolName: "send_email" };

describe("editOutgoingDraft", () => {
  it.each([
    { request: args, expected: edited },
    {
      request: [CATALOG_APPROVAL_TOOL, "direct", { route, args }],
      expected: [CATALOG_APPROVAL_TOOL, "direct", { route, args: edited }],
    },
    {
      request: [
        CATALOG_APPROVAL_TOOL,
        "app_execute_tool",
        { id: "original", arguments: args },
        route,
      ],
      expected: [
        CATALOG_APPROVAL_TOOL,
        "app_execute_tool",
        { id: "original", arguments: edited },
        route,
      ],
    },
  ])("changes the editable arguments and preserves the approved route", ({ request, expected }) => {
    expect(
      editOutgoingDraft({ id: "effect", request }, draft, outgoingDraftAnswer(values)),
    ).toEqual({
      values,
      request: expected,
    });
  });

  it("edits a single action and refuses a batch with a different operation or more actions", () => {
    const batch = { items: "tools", action: "action", arguments: "arguments", operation: "send" };
    const item = { action: "send", arguments: args };
    const answer = outgoingDraftAnswer(values);
    const batchDraft = { ...draft, batch };
    expect(
      editOutgoingDraft({ id: "effect", request: { tools: [item] } }, batchDraft, answer),
    ).toEqual({
      values,
      request: { tools: [{ ...item, arguments: edited }] },
    });
    expect(
      editOutgoingDraft({ id: "effect", request: { tools: [item, item] } }, batchDraft, answer),
    ).toBeUndefined();
    expect(
      editOutgoingDraft(
        { id: "effect", request: { tools: [{ ...item, action: "another" }] } },
        batchDraft,
        answer,
      ),
    ).toBeUndefined();
  });

  it("keeps an omitted email body absent unless the owner writes one", () => {
    const original = { to: draft.values.to, subject: "Review" };
    const subjectOnly = {
      ...draft,
      keys: { ...draft.keys, to: "to" },
      values: { ...values, to: original.to, body: "" },
    };
    const effect = { id: "effect", request: { ...original, subject: values.subject } };
    expect(
      editOutgoingDraft(effect, subjectOnly, outgoingDraftAnswer(subjectOnly.values))?.request,
    ).toEqual(effect.request);
    expect(editOutgoingDraft(effect, subjectOnly, outgoingDraftAnswer(values))?.request).toEqual({
      to: values.to,
      subject: values.subject,
      body: values.body,
    });
  });

  it("can edit a conversation from a channel ID to a named channel", () => {
    const message = { kind: "message", to: "C12345", body: "Note" } as const;
    const update = { ...message, to: "#general" };
    const card = { source: "Team chat", keys: { to: "channel", body: "text" }, values: message };
    const effect = { id: "effect", request: { channel: message.to, text: message.body } };
    expect(editOutgoingDraft(effect, card, outgoingDraftAnswer(update))?.request).toEqual({
      channel: "#general",
      text: message.body,
    });
  });

  it("enforces toReadOnly and maxLength on message drafts", () => {
    const reviewDraft: OutgoingDraft = {
      source: "Google Play review",
      toReadOnly: true,
      maxLength: 20,
      keys: { to: "reviewKey", body: "body" },
      values: {
        kind: "message",
        to: "play:com.app:rev-1",
        body: "This initial draft is slightly too long",
      },
    };
    const effect = {
      id: "effect",
      request: {
        reviewKey: "play:com.app:rev-1",
        body: "This initial draft is slightly too long",
      },
    };
    expect(
      editOutgoingDraft(
        effect,
        reviewDraft,
        outgoingDraftAnswer({ kind: "message", to: "play:com.app:rev-2", body: "Thanks!" }),
      ),
    ).toBeUndefined();
    expect(
      editOutgoingDraft(
        effect,
        reviewDraft,
        outgoingDraftAnswer({
          kind: "message",
          to: "play:com.app:rev-1",
          body: "Still over twenty characters",
        }),
      ),
    ).toBeUndefined();
    expect(
      editOutgoingDraft(
        effect,
        reviewDraft,
        outgoingDraftAnswer({
          kind: "message",
          to: "play:com.app:rev-1",
          body: "Thanks for trying!",
        }),
      )?.request,
    ).toEqual({
      reviewKey: "play:com.app:rev-1",
      body: "Thanks for trying!",
    });
  });

  it("rejects an unreviewed request, invalid destination or extra arguments", () => {
    const effect = { id: "effect", request: args };
    expect(editOutgoingDraft(effect, draft, "allow")).toBeUndefined();
    expect(
      editOutgoingDraft(effect, draft, outgoingDraftAnswer({ ...values, subject: "", body: "" })),
    ).toBeUndefined();
    expect(
      editOutgoingDraft(effect, draft, outgoingDraftAnswer({ ...values, to: "invalid" })),
    ).toBeUndefined();
    expect(
      editOutgoingDraft(
        effect,
        draft,
        JSON.stringify({ outgoingDraft: { ...values, bcc: ["hidden@example.test"] } }),
      ),
    ).toBeUndefined();
    expect(
      editOutgoingDraft({ ...effect, request: edited }, draft, outgoingDraftAnswer(values)),
    ).toBeUndefined();
  });

  it("edits array recipients, adds or clears cc and bcc, and preserves read-only from", () => {
    const multiDraft: OutgoingDraft = {
      source: "Fastmail",
      from: "me@example.test",
      keys: {
        to: "to",
        subject: "subject",
        body: "textBody",
        from: "from",
        cc: "cc",
        bcc: "bcc",
      },
      formats: { to: "array", cc: "array", bcc: "array" },
      values: {
        kind: "email",
        to: "sam@example.test",
        cc: "alex@example.test",
        subject: "Review",
        body: "First draft",
      },
    };
    const effect = {
      id: "effect",
      request: {
        from: "me@example.test",
        to: ["sam@example.test"],
        cc: ["alex@example.test"],
        subject: "Review",
        textBody: "First draft",
      },
    };
    const nextValues = {
      kind: "email" as const,
      to: "sam@example.test, pat@example.test",
      cc: "",
      bcc: "archive@example.test",
      subject: "Revised",
      body: "Updated draft",
    };
    expect(editOutgoingDraft(effect, multiDraft, outgoingDraftAnswer(nextValues))).toEqual({
      values: {
        kind: "email",
        to: "sam@example.test, pat@example.test",
        bcc: "archive@example.test",
        subject: "Revised",
        body: "Updated draft",
      },
      request: {
        from: "me@example.test",
        to: ["sam@example.test", "pat@example.test"],
        bcc: ["archive@example.test"],
        subject: "Revised",
        textBody: "Updated draft",
      },
    });
    expect(
      editOutgoingDraft(
        { ...effect, request: { ...effect.request, from: "other@example.test" } },
        multiDraft,
        outgoingDraftAnswer(nextValues),
      ),
    ).toBeUndefined();
  });

  it("rejects multiple To addresses on a single-recipient draft and undeclared cc/bcc", () => {
    const effect = { id: "effect", request: args };
    expect(
      editOutgoingDraft(
        effect,
        draft,
        outgoingDraftAnswer({ ...values, to: "a@example.test, b@example.test" }),
      ),
    ).toBeUndefined();
    expect(
      editOutgoingDraft(effect, draft, outgoingDraftAnswer({ ...values, cc: "copy@example.test" })),
    ).toBeUndefined();
  });

  it("round-trips split recipient_email + extra_recipients and upgrades string_or_array recipients", () => {
    const splitDraft: OutgoingDraft = {
      source: "Gmail",
      from: "me@example.test",
      keys: {
        to: "recipient_email",
        extraTo: "extra_recipients",
        from: "from_email",
        subject: "subject",
        body: "body",
      },
      formats: { to: "single" },
      values: {
        kind: "email",
        to: "sam@example.test",
        subject: "Review",
        body: "Draft",
      },
    };
    const splitEffect = {
      id: "effect",
      request: {
        from_email: "me@example.test",
        recipient_email: "sam@example.test",
        subject: "Review",
        body: "Draft",
      },
    };
    expect(
      editOutgoingDraft(
        splitEffect,
        splitDraft,
        outgoingDraftAnswer({
          kind: "email",
          to: "sam@example.test, alex@example.test",
          subject: "Review",
          body: "Draft",
        }),
      )?.request,
    ).toEqual({
      from_email: "me@example.test",
      recipient_email: "sam@example.test",
      extra_recipients: ["alex@example.test"],
      subject: "Review",
      body: "Draft",
    });

    const unionDraft: OutgoingDraft = {
      source: "Fastmail",
      keys: { to: "to", subject: "subject", body: "body" },
      formats: { to: "string_or_array" },
      values: { kind: "email", to: "sam@example.test", subject: "Review", body: "Draft" },
    };
    const unionEffect = {
      id: "effect",
      request: { to: "sam@example.test", subject: "Review", body: "Draft" },
    };
    expect(
      editOutgoingDraft(
        unionEffect,
        unionDraft,
        outgoingDraftAnswer({
          kind: "email",
          to: "sam@example.test, pat@example.test",
          subject: "Review",
          body: "Draft",
        }),
      )?.request,
    ).toEqual({
      to: ["sam@example.test", "pat@example.test"],
      subject: "Review",
      body: "Draft",
    });
  });
});
