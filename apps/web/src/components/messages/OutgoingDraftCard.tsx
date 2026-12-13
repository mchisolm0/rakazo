import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageBlock, OutgoingDraftValues, ThreadMessage } from "@rakazo/contracts";
import {
  mergeOutgoingDraftValues,
  outgoingDraftAnswer,
  outgoingDraftPresentation,
  outgoingDraftValuesEqual,
  validateOutgoingDraftEdit,
} from "@rakazo/contracts";
import { Button, Input, Textarea, toast } from "@rakazo/ui-web";
import { Mail, MessageSquare } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ArtifactTarget } from "../../lib/pages/artifact-open";
import { useSave } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { BuiCard } from "../ai/primitives";

export function OutgoingDraftCard({
  block,
  message,
  target,
  canAnswer,
}: {
  block: Extract<MessageBlock, { kind: "ask" }>;
  message: ThreadMessage;
  target: ArtifactTarget;
  canAnswer: boolean;
}) {
  const draft = block.outgoingDraft!;
  const { t } = useLingui();
  const id = useId();
  const propRevision = draft.revision ?? 0;
  const [values, setValues] = useState(draft.values);
  const [propValues, setPropValues] = useState(draft.values);
  const [savedValues, setSavedValues] = useState(draft.values);
  const appliedRevisionRef = useRef(propRevision);
  const [showCc, setShowCc] = useState(Boolean(draft.values.kind === "email" && draft.values.cc));
  const [showBcc, setShowBcc] = useState(
    Boolean(draft.values.kind === "email" && draft.values.bcc),
  );
  const answer = useSave({
    save: (input: string, rpc) =>
      rpc.threads.answer({
        ...target,
        runId: message.runId!,
        messageId: message.id,
        answer: input,
      }),
  });
  const saveDraft = useSave({
    save: (next: OutgoingDraftValues, rpc) =>
      rpc.threads.saveOutgoingDraft({
        ...target,
        runId: message.runId!,
        messageId: message.id,
        values: next,
      }),
    onSaved: (saved) => {
      if (saved.revision < appliedRevisionRef.current) return;
      appliedRevisionRef.current = saved.revision;
      setValues(saved.values);
      setSavedValues(saved.values);
      if (saved.values.kind === "email") {
        if (saved.values.cc) setShowCc(true);
        if (saved.values.bcc) setShowBcc(true);
      }
      toast.success(t`Draft saved`);
    },
  });
  const validValues = validateOutgoingDraftEdit(draft, values);
  if (
    propRevision > appliedRevisionRef.current ||
    (propRevision === appliedRevisionRef.current &&
      !outgoingDraftValuesEqual(propValues, draft.values))
  ) {
    const matchesInFlightSave = Boolean(
      saveDraft.pending &&
        saveDraft.input &&
        validValues &&
        outgoingDraftValuesEqual(validValues, saveDraft.input),
    );
    const nextValues = matchesInFlightSave
      ? draft.values
      : mergeOutgoingDraftValues(savedValues, values, draft.values);
    appliedRevisionRef.current = propRevision;
    setPropValues(draft.values);
    setSavedValues(draft.values);
    setValues(nextValues);
    if (nextValues.kind === "email") {
      if (nextValues.cc) setShowCc(true);
      if (nextValues.bcc) setShowBcc(true);
    }
  }
  const { status, shown, isEmail } = outgoingDraftPresentation(
    block,
    draft.values,
    values,
    canAnswer && Boolean(message.runId),
    !answer.pending && !answer.error ? answer.input : undefined,
  );
  const open = status === "pending";
  const busy = answer.pending || saveDraft.pending;
  const dirty = !outgoingDraftValuesEqual(values, savedValues);
  const activeError = answer.error ?? saveDraft.error;
  const fromLabel = t`From`;
  const toLabel = t`To`;
  const ccLabel = t`Cc`;
  const bccLabel = t`Bcc`;
  const Icon = isEmail ? Mail : MessageSquare;
  const inlineField = "rounded-sm border-transparent px-0 py-0 shadow-none dark:bg-transparent";
  const rowLabel = `shrink-0 text-body-sm text-muted-foreground${isEmail ? " min-w-10" : ""}`;
  const canEditTo = open && !draft.toReadOnly;
  const overMaxLength = draft.maxLength !== undefined && values.body.length > draft.maxLength;
  const canEditCc = Boolean(isEmail && draft.keys.cc);
  const canEditBcc = Boolean(isEmail && draft.keys.bcc);
  const ccVisible = canEditCc && (open ? showCc : shown.kind === "email" && Boolean(shown.cc));
  const bccVisible = canEditBcc && (open ? showBcc : shown.kind === "email" && Boolean(shown.bcc));

  return (
    <BuiCard
      data-testid="outgoing-draft-card"
      className="w-full min-w-0 max-w-xl overflow-hidden border border-border"
    >
      <div className="px-5 pt-5 sm:px-6">
        <div className="flex items-center gap-2 text-body-sm text-muted-foreground">
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          {t`${draft.source} draft`}
        </div>
        {open && block.detail ? (
          <p className="mt-3 whitespace-pre-wrap break-words border-s-2 border-warning ps-3 text-body-sm">
            {block.detail}
          </p>
        ) : null}
        <fieldset disabled={busy} className="mt-4 min-w-0">
          {shown.kind === "email" ? (
            open && values.kind === "email" ? (
              <Input
                aria-label={t`Subject`}
                placeholder={t`Subject`}
                className={`${inlineField} mb-1 text-body-lg font-semibold md:text-body-lg`}
                value={values.subject}
                onChange={(event) => setValues({ ...values, subject: event.target.value })}
              />
            ) : shown.subject ? (
              <p className="mb-1 break-words py-2 text-body-lg font-semibold">{shown.subject}</p>
            ) : null
          ) : null}
          {isEmail && draft.from ? (
            <div className="flex min-w-0 items-baseline gap-3 border-b border-border py-2">
              <span className={rowLabel}>{fromLabel}</span>
              <p className="min-w-0 break-all text-body text-muted-foreground">{draft.from}</p>
            </div>
          ) : null}
          <div
            className={`flex min-w-0 items-baseline gap-3 border-b border-border pb-2${isEmail && draft.from ? " pt-2" : ""}`}
          >
            {canEditTo ? (
              <label htmlFor={`${id}-to`} className={rowLabel}>
                {toLabel}
              </label>
            ) : (
              <span className={rowLabel}>{toLabel}</span>
            )}
            {canEditTo ? (
              <Textarea
                id={`${id}-to`}
                rows={1}
                inputMode={isEmail ? "email" : "text"}
                spellCheck={false}
                autoCapitalize="none"
                className={`${inlineField} min-h-0 flex-1 resize-none break-all`}
                value={values.to}
                onChange={(event) => setValues({ ...values, to: event.target.value })}
              />
            ) : (
              <p
                className={`min-w-0 flex-1 break-all text-body${draft.toReadOnly ? " text-muted-foreground" : ""}`}
              >
                {shown.to}
              </p>
            )}
            {open && isEmail && ((canEditCc && !showCc) || (canEditBcc && !showBcc)) ? (
              <div className="flex shrink-0 items-center gap-2">
                {canEditCc && !showCc ? (
                  <button
                    type="button"
                    className="text-body-sm text-muted-foreground transition-colors hover:text-foreground"
                    onClick={() => setShowCc(true)}
                  >
                    {ccLabel}
                  </button>
                ) : null}
                {canEditBcc && !showBcc ? (
                  <button
                    type="button"
                    className="text-body-sm text-muted-foreground transition-colors hover:text-foreground"
                    onClick={() => setShowBcc(true)}
                  >
                    {bccLabel}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          {ccVisible ? (
            <div className="flex min-w-0 items-baseline gap-3 border-b border-border py-2">
              {open ? (
                <label htmlFor={`${id}-cc`} className={rowLabel}>
                  {ccLabel}
                </label>
              ) : (
                <span className={rowLabel}>{ccLabel}</span>
              )}
              {open && values.kind === "email" ? (
                <Textarea
                  id={`${id}-cc`}
                  rows={1}
                  inputMode="email"
                  spellCheck={false}
                  autoCapitalize="none"
                  className={`${inlineField} min-h-0 flex-1 resize-none break-all`}
                  value={values.cc ?? ""}
                  onChange={(event) => setValues({ ...values, cc: event.target.value })}
                />
              ) : shown.kind === "email" ? (
                <p className="min-w-0 flex-1 break-all text-body">{shown.cc}</p>
              ) : null}
            </div>
          ) : null}
          {bccVisible ? (
            <div className="flex min-w-0 items-baseline gap-3 border-b border-border py-2">
              {open ? (
                <label htmlFor={`${id}-bcc`} className={rowLabel}>
                  {bccLabel}
                </label>
              ) : (
                <span className={rowLabel}>{bccLabel}</span>
              )}
              {open && values.kind === "email" ? (
                <Textarea
                  id={`${id}-bcc`}
                  rows={1}
                  inputMode="email"
                  spellCheck={false}
                  autoCapitalize="none"
                  className={`${inlineField} min-h-0 flex-1 resize-none break-all`}
                  value={values.bcc ?? ""}
                  onChange={(event) => setValues({ ...values, bcc: event.target.value })}
                />
              ) : shown.kind === "email" ? (
                <p className="min-w-0 flex-1 break-all text-body">{shown.bcc}</p>
              ) : null}
            </div>
          ) : null}
          <div className="py-4">
            {open ? (
              <Textarea
                aria-label={t`Message`}
                placeholder={t`Message`}
                rows={3}
                className={`${inlineField} min-h-20 resize-none leading-relaxed`}
                value={values.body}
                onChange={(event) => setValues({ ...values, body: event.target.value })}
              />
            ) : (
              <p className="whitespace-pre-wrap break-words leading-relaxed">{shown.body}</p>
            )}
          </div>
        </fieldset>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/30 px-5 py-3 sm:px-6">
        {open ? (
          <>
            {draft.maxLength !== undefined ? (
              <span
                className={`me-auto tabular-nums text-body-sm ${overMaxLength ? "text-destructive" : "text-muted-foreground"}`}
              >
                {values.body.length}/{draft.maxLength}
              </span>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              disabled={busy}
              onClick={() => answer.run("deny")}
            >
              <Trans>Discard</Trans>
            </Button>
            {dirty ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || !validValues}
                onClick={() => {
                  if (validValues) saveDraft.run(validValues);
                }}
              >
                <Trans>Save draft</Trans>
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              className="min-w-16"
              disabled={busy || !validValues}
              onClick={() => {
                if (validValues) answer.run(outgoingDraftAnswer(validValues));
              }}
            >
              <Trans>Send</Trans>
            </Button>
          </>
        ) : (
          <div className="text-body-sm text-muted-foreground">
            {status === "expired"
              ? t`Expired`
              : status === "discarded"
                ? t`Discarded`
                : status === "approved"
                  ? t`Approved`
                  : t`No longer active`}
          </div>
        )}
      </div>
      {activeError ? (
        <p role="alert" className="px-5 pb-3 text-body-sm text-destructive sm:px-6">
          {errorText(activeError, t`Couldn’t submit the draft`)}
        </p>
      ) : null}
    </BuiCard>
  );
}
