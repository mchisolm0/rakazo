// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { MessageBlock, OutgoingDraftValues, ThreadMessage } from "@rakazo/contracts";
import { outgoingDraftAnswer } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw(parts, ...values),
  }),
}));

const { rpc } = vi.hoisted(() => ({
  rpc: {
    threads: {
      saveOutgoingDraft: vi.fn(async (input: { values: OutgoingDraftValues }) => ({
        ok: true as const,
        values: input.values,
        revision: 1,
      })),
      answer: vi.fn(async () => ({ ok: true as const })),
    },
  },
}));

vi.mock("../../lib/query/rpc", () => ({
  rpc,
  rpcForSpace: () => rpc,
  createSpaceRpc: () => rpc,
  selectedSpaceId: () => null,
}));

import { OutgoingDraftCard } from "./OutgoingDraftCard";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  rpc.threads.saveOutgoingDraft.mockClear();
  rpc.threads.answer.mockClear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function setControlValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

it("keeps saved draft values when the save response arrives before the thread update", async () => {
  const block: Extract<MessageBlock, { kind: "ask" }> = {
    kind: "ask",
    text: "Gmail",
    approvalEffectId: "effect-1",
    status: "pending",
    actions: [
      { id: "allow", label: "Send" },
      { id: "deny", label: "Discard" },
    ],
    outgoingDraft: {
      source: "Gmail",
      keys: { to: "recipient_email", subject: "subject", body: "body", cc: "cc" },
      formats: { to: "single", cc: "array" },
      values: {
        kind: "email",
        to: "sam@example.test",
        subject: "Original subject",
        body: "Original body",
      },
    },
  };
  const message = {
    id: "msg-1",
    runId: "run-1",
    role: "bot",
    blocks: [block],
  } as unknown as ThreadMessage;
  const client = new QueryClient();

  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <OutgoingDraftCard block={block} message={message} target={{ botId: "bot-1" }} canAnswer />
      </QueryClientProvider>,
    );
  });

  const bodyField = container.querySelector(
    'textarea[aria-label="Message"]',
  ) as HTMLTextAreaElement;
  await act(async () => {
    setControlValue(bodyField, "Saved edited body");
  });

  const saveButton = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === "Save draft",
  );
  expect(saveButton).toBeTruthy();

  await act(async () => {
    saveButton!.click();
  });

  // Props still hold the pre-save block; local form must keep the saved edits, not revert.
  expect(bodyField.value).toBe("Saved edited body");

  const sendButton = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === "Send",
  );
  await act(async () => {
    sendButton!.click();
  });

  expect(rpc.threads.answer).toHaveBeenCalledWith({
    botId: "bot-1",
    runId: "run-1",
    messageId: "msg-1",
    answer: outgoingDraftAnswer({
      kind: "email",
      to: "sam@example.test",
      subject: "Original subject",
      body: "Saved edited body",
    }),
  });
});

it("ignores a stale save response when a newer draft revision already arrived via props", async () => {
  const pendingSave = deferred<{ ok: true; values: OutgoingDraftValues; revision: number }>();
  rpc.threads.saveOutgoingDraft.mockImplementationOnce(() => pendingSave.promise);

  const baseDraft = {
    source: "Gmail",
    revision: 0,
    keys: { to: "to", subject: "subject", body: "body" },
    formats: { to: "array" as const },
    values: {
      kind: "email" as const,
      to: "sam@example.test",
      subject: "Original subject",
      body: "Original body",
    },
  };
  const makeBlock = (draft: typeof baseDraft): Extract<MessageBlock, { kind: "ask" }> => ({
    kind: "ask",
    text: "Gmail",
    approvalEffectId: "effect-1",
    status: "pending",
    actions: [
      { id: "allow", label: "Send" },
      { id: "deny", label: "Discard" },
    ],
    outgoingDraft: draft,
  });
  const makeMessage = (block: Extract<MessageBlock, { kind: "ask" }>) =>
    ({ id: "msg-1", runId: "run-1", role: "bot", blocks: [block] }) as unknown as ThreadMessage;
  const client = new QueryClient();
  const initialBlock = makeBlock(baseDraft);

  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <OutgoingDraftCard
          block={initialBlock}
          message={makeMessage(initialBlock)}
          target={{ botId: "bot-1" }}
          canAnswer
        />
      </QueryClientProvider>,
    );
  });

  const toField = container.querySelector('textarea[id$="-to"]') as HTMLTextAreaElement;
  const bodyField = container.querySelector(
    'textarea[aria-label="Message"]',
  ) as HTMLTextAreaElement;
  await act(async () => {
    // Unspaced comma list differs from normalized save input ("a@example.test, b@example.test").
    setControlValue(toField, "a@example.test,b@example.test");
    setControlValue(bodyField, "Web edit A");
  });

  const saveButton = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === "Save draft",
  );
  await act(async () => {
    saveButton!.click();
  });

  // Newer revision from another device arrives via thread stream before Save A resolves.
  const newerBlock = makeBlock({
    ...baseDraft,
    revision: 2,
    values: { ...baseDraft.values, to: "mobile@example.test", body: "Mobile edit B" },
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <OutgoingDraftCard
          block={newerBlock}
          message={makeMessage(newerBlock)}
          target={{ botId: "bot-1" }}
          canAnswer
        />
      </QueryClientProvider>,
    );
  });

  // Delayed Save A response resolves with older revision 1 and must not overwrite revision 2.
  await act(async () => {
    pendingSave.resolve({
      ok: true,
      values: { ...baseDraft.values, to: "a@example.test, b@example.test", body: "Web edit A" },
      revision: 1,
    });
    await pendingSave.promise;
  });

  expect(toField.value).toBe("mobile@example.test");
  expect(bodyField.value).toBe("Mobile edit B");
});

it("merges streamed changes into untouched fields without dropping local edits", async () => {
  const baseDraft = {
    source: "Gmail",
    revision: 0,
    keys: { to: "to", subject: "subject", body: "body", cc: "cc" },
    formats: { to: "array" as const, cc: "array" as const },
    values: {
      kind: "email" as const,
      to: "sam@example.test",
      subject: "Original subject",
      body: "Original body",
    },
  };
  const makeBlock = (
    draft: typeof baseDraft & { values: OutgoingDraftValues },
  ): Extract<MessageBlock, { kind: "ask" }> => ({
    kind: "ask",
    text: "Gmail",
    approvalEffectId: "effect-1",
    status: "pending",
    actions: [
      { id: "allow", label: "Send" },
      { id: "deny", label: "Discard" },
    ],
    outgoingDraft: draft,
  });
  const makeMessage = (block: Extract<MessageBlock, { kind: "ask" }>) =>
    ({ id: "msg-1", runId: "run-1", role: "bot", blocks: [block] }) as unknown as ThreadMessage;
  const client = new QueryClient();
  const initialBlock = makeBlock(baseDraft);

  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <OutgoingDraftCard
          block={initialBlock}
          message={makeMessage(initialBlock)}
          target={{ botId: "bot-1" }}
          canAnswer
        />
      </QueryClientProvider>,
    );
  });

  const bodyField = container.querySelector(
    'textarea[aria-label="Message"]',
  ) as HTMLTextAreaElement;
  await act(async () => {
    setControlValue(bodyField, "Local body edit");
  });

  // Another device saves a Cc recipient while this tab has an unsaved body edit.
  const streamedBlock = makeBlock({
    ...baseDraft,
    revision: 1,
    values: {
      ...baseDraft.values,
      cc: "alex@example.test",
    },
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <OutgoingDraftCard
          block={streamedBlock}
          message={makeMessage(streamedBlock)}
          target={{ botId: "bot-1" }}
          canAnswer
        />
      </QueryClientProvider>,
    );
  });

  const ccField = container.querySelector('textarea[id$="-cc"]') as HTMLTextAreaElement | null;
  expect(bodyField.value).toBe("Local body edit");
  expect(ccField?.value).toBe("alex@example.test");

  const sendButton = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === "Send",
  );
  await act(async () => {
    sendButton!.click();
  });

  expect(rpc.threads.answer).toHaveBeenCalledWith({
    botId: "bot-1",
    runId: "run-1",
    messageId: "msg-1",
    answer: outgoingDraftAnswer({
      kind: "email",
      to: "sam@example.test",
      subject: "Original subject",
      body: "Local body edit",
      cc: "alex@example.test",
    }),
  });
});

it("locks toReadOnly message targets and blocks Send until body fits maxLength", async () => {
  const block: Extract<MessageBlock, { kind: "ask" }> = {
    kind: "ask",
    text: "Google Play review",
    approvalEffectId: "effect-1",
    status: "pending",
    actions: [
      { id: "allow", label: "Send" },
      { id: "deny", label: "Discard" },
    ],
    outgoingDraft: {
      source: "Google Play review",
      toReadOnly: true,
      maxLength: 20,
      keys: { to: "reviewKey", body: "body" },
      values: {
        kind: "message",
        to: "play:com.sowinghope.count:rev-1",
        body: "This draft starts over 20 chars",
      },
    },
  };
  const message = {
    id: "msg-1",
    runId: "run-1",
    role: "bot",
    blocks: [block],
  } as unknown as ThreadMessage;
  const client = new QueryClient();

  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <OutgoingDraftCard block={block} message={message} target={{ botId: "bot-1" }} canAnswer />
      </QueryClientProvider>,
    );
  });

  expect(container.querySelector('textarea[id$="-to"]')).toBeNull();
  expect(container.textContent).toContain("play:com.sowinghope.count:rev-1");
  expect(container.textContent).toContain("31/20");

  const getSendButton = () =>
    Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Send",
    ) as HTMLButtonElement;
  expect(getSendButton().disabled).toBe(true);

  const bodyField = container.querySelector(
    'textarea[aria-label="Message"]',
  ) as HTMLTextAreaElement;
  await act(async () => {
    setControlValue(bodyField, "Fixed in v1.2!");
  });

  expect(container.textContent).toContain("14/20");
  expect(getSendButton().disabled).toBe(false);

  await act(async () => {
    getSendButton().click();
  });

  expect(rpc.threads.answer).toHaveBeenCalledWith({
    botId: "bot-1",
    runId: "run-1",
    messageId: "msg-1",
    answer: outgoingDraftAnswer({
      kind: "message",
      to: "play:com.sowinghope.count:rev-1",
      body: "Fixed in v1.2!",
    }),
  });
});
