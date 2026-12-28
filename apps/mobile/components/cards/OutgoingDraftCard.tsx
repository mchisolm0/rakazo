import { useLingui } from "@lingui/react/macro";
import type { MessageBlock, OutgoingDraftValues } from "@rakazo/contracts";
import {
  mergeOutgoingDraftValues,
  outgoingDraftAnswer,
  outgoingDraftPresentation,
  outgoingDraftValuesEqual,
  validateOutgoingDraftEdit,
} from "@rakazo/contracts";
import { typeScale } from "@rakazo/ui-tokens";
import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import type { MobileArtifactTarget } from "../../lib/artifacts/artifact-open";
import { native, useMobileTokens } from "../../lib/native/native";
import { useSave } from "../../lib/query/query";
import { useThreadReadOnly } from "../../lib/thread/thread-read-only";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSymbol } from "../native/native-symbol";

export function OutgoingDraftCard({
  block,
  messageId,
  runId,
  target,
  canAnswer,
}: {
  block: Extract<MessageBlock, { kind: "ask" }>;
  messageId: string;
  runId?: string | null;
  target: MobileArtifactTarget;
  canAnswer: boolean;
}) {
  const draft = block.outgoingDraft!;
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const readOnly = useThreadReadOnly();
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
    save: (input: { runId: string; answer: string }, send) =>
      send("threads/answer", { ...target, messageId, ...input }),
  });
  const saveDraft = useSave({
    save: (input: { runId: string; values: OutgoingDraftValues }, send) =>
      send("threads/saveOutgoingDraft", { ...target, messageId, ...input }),
    onSaved: (saved) => {
      if (saved.revision < appliedRevisionRef.current) return;
      appliedRevisionRef.current = saved.revision;
      setValues(saved.values);
      setSavedValues(saved.values);
      if (saved.values.kind === "email") {
        if (saved.values.cc) setShowCc(true);
        if (saved.values.bcc) setShowBcc(true);
      }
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
        outgoingDraftValuesEqual(validValues, saveDraft.input.values),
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
    canAnswer && Boolean(runId) && !readOnly,
    !answer.pending && !answer.error ? answer.input?.answer : undefined,
  );
  const open = status === "pending";
  const busy = answer.pending || saveDraft.pending;
  const dirty = !outgoingDraftValuesEqual(values, savedValues);
  const activeError = answer.error ?? saveDraft.error;
  const fromLabel = t`From`;
  const toLabel = t`To`;
  const ccLabel = t`Cc`;
  const bccLabel = t`Bcc`;
  const caption = [typeScale.caption, { color: tokens.mutedForeground }];
  const rowLabel = isEmail ? [...caption, styles.emailLabel] : caption;
  const body = [typeScale.body, { color: tokens.foreground }];
  const mutedBody = [typeScale.body, { color: tokens.mutedForeground }];
  const subjectStyle = [typeScale.headline, { color: tokens.foreground }];
  const editable = Boolean(open && !busy);
  const canEditTo = open && !draft.toReadOnly;
  const overMaxLength = draft.maxLength !== undefined && values.body.length > draft.maxLength;
  const canEditCc = Boolean(isEmail && draft.keys.cc);
  const canEditBcc = Boolean(isEmail && draft.keys.bcc);
  const ccVisible = canEditCc && (open ? showCc : shown.kind === "email" && Boolean(shown.cc));
  const bccVisible = canEditBcc && (open ? showBcc : shown.kind === "email" && Boolean(shown.bcc));

  return (
    <View style={[styles.card, { backgroundColor: tokens.card, borderColor: tokens.border }]}>
      <View style={styles.content}>
        <View style={styles.header}>
          <NativeSymbol
            ios={isEmail ? "envelope" : "bubble.left"}
            android={isEmail ? "mail-outline" : "chatbubble-outline"}
            size={16}
            color={tokens.mutedForeground}
          />
          <Text style={caption}>{t`${draft.source} draft`}</Text>
        </View>
        {open && block.detail ? (
          <Text
            style={[styles.warning, { borderStartColor: tokens.warning, color: tokens.foreground }]}
          >
            {block.detail}
          </Text>
        ) : null}
        {shown.kind === "email" ? (
          open && values.kind === "email" ? (
            <TextInput
              accessibilityLabel={t`Subject`}
              placeholder={t`Subject`}
              placeholderTextColor={tokens.mutedForeground}
              value={values.subject}
              onChangeText={(subject) => setValues({ ...values, subject })}
              style={[styles.input, ...subjectStyle]}
              editable={editable}
            />
          ) : shown.subject ? (
            <Text style={subjectStyle}>{shown.subject}</Text>
          ) : null
        ) : null}
        {isEmail && draft.from ? (
          <View style={[styles.recipient, { borderBottomColor: tokens.border }]}>
            <Text style={rowLabel}>{fromLabel}</Text>
            <Text style={[styles.recipientValue, ...mutedBody]}>{draft.from}</Text>
          </View>
        ) : null}
        <View style={[styles.recipient, { borderBottomColor: tokens.border }]}>
          <Text style={rowLabel}>{toLabel}</Text>
          {canEditTo ? (
            <TextInput
              accessibilityLabel={toLabel}
              keyboardType={isEmail ? "email-address" : "default"}
              autoCapitalize="none"
              autoCorrect={false}
              multiline
              value={values.to}
              onChangeText={(to) => setValues({ ...values, to })}
              style={[styles.input, styles.recipientValue, ...body]}
              editable={editable}
            />
          ) : (
            <Text style={[styles.recipientValue, ...(draft.toReadOnly ? mutedBody : body)]}>
              {shown.to}
            </Text>
          )}
          {open && isEmail && ((canEditCc && !showCc) || (canEditBcc && !showBcc)) ? (
            <View style={styles.recipientToggles}>
              {canEditCc && !showCc ? (
                <Pressable accessibilityRole="button" onPress={() => setShowCc(true)}>
                  <Text style={caption}>{ccLabel}</Text>
                </Pressable>
              ) : null}
              {canEditBcc && !showBcc ? (
                <Pressable accessibilityRole="button" onPress={() => setShowBcc(true)}>
                  <Text style={caption}>{bccLabel}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
        {ccVisible ? (
          <View style={[styles.recipient, { borderBottomColor: tokens.border }]}>
            <Text style={rowLabel}>{ccLabel}</Text>
            {open && values.kind === "email" ? (
              <TextInput
                accessibilityLabel={ccLabel}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                multiline
                value={values.cc ?? ""}
                onChangeText={(cc) => setValues({ ...values, cc })}
                style={[styles.input, styles.recipientValue, ...body]}
                editable={editable}
              />
            ) : shown.kind === "email" ? (
              <Text style={[styles.recipientValue, ...body]}>{shown.cc}</Text>
            ) : null}
          </View>
        ) : null}
        {bccVisible ? (
          <View style={[styles.recipient, { borderBottomColor: tokens.border }]}>
            <Text style={rowLabel}>{bccLabel}</Text>
            {open && values.kind === "email" ? (
              <TextInput
                accessibilityLabel={bccLabel}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                multiline
                value={values.bcc ?? ""}
                onChangeText={(bcc) => setValues({ ...values, bcc })}
                style={[styles.input, styles.recipientValue, ...body]}
                editable={editable}
              />
            ) : shown.kind === "email" ? (
              <Text style={[styles.recipientValue, ...body]}>{shown.bcc}</Text>
            ) : null}
          </View>
        ) : null}
        {open ? (
          <TextInput
            accessibilityLabel={t`Message`}
            placeholder={t`Message`}
            placeholderTextColor={tokens.mutedForeground}
            value={values.body}
            onChangeText={(body) => setValues({ ...values, body })}
            style={[styles.input, styles.message, ...body]}
            editable={editable}
            multiline
          />
        ) : (
          <Text style={body}>{shown.body}</Text>
        )}
      </View>
      <View
        style={[styles.footer, { backgroundColor: native.fill, borderTopColor: tokens.border }]}
      >
        {open && runId ? (
          <>
            {draft.maxLength !== undefined ? (
              <Text
                style={[
                  styles.counter,
                  typeScale.caption,
                  { color: overMaxLength ? tokens.destructive : tokens.mutedForeground },
                ]}
              >
                {values.body.length}/{draft.maxLength}
              </Text>
            ) : null}
            <NativeActionButton
              label={t`Discard`}
              prominence="quiet"
              style={styles.action}
              disabled={busy}
              onPress={() => answer.run({ runId, answer: "deny" })}
            />
            {dirty ? (
              <NativeActionButton
                label={t`Save draft`}
                prominence="secondary"
                style={styles.action}
                busy={saveDraft.pending}
                disabled={busy || !validValues}
                onPress={() => {
                  if (validValues) saveDraft.run({ runId, values: validValues });
                }}
              />
            ) : null}
            <NativeActionButton
              label={t`Send`}
              fill={false}
              style={styles.action}
              busy={answer.pending && answer.input?.answer !== "deny"}
              disabled={busy || !validValues}
              onPress={() => {
                if (validValues) answer.run({ runId, answer: outgoingDraftAnswer(validValues) });
              }}
            />
          </>
        ) : (
          <Text style={caption}>
            {status === "expired"
              ? t`Expired`
              : status === "discarded"
                ? t`Discarded`
                : status === "approved"
                  ? t`Approved`
                  : t`No longer active`}
          </Text>
        )}
      </View>
      {activeError ? (
        <Text accessibilityRole="alert" style={[styles.error, { color: tokens.destructive }]}>
          {errorText(activeError, t`Couldn’t submit the draft`)}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    maxWidth: 576,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  content: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 12, gap: 12 },
  header: { flexDirection: "row", alignItems: "center", gap: 8 },
  warning: { ...typeScale.secondary, borderStartWidth: 2, paddingStart: 10 },
  input: { padding: 0 },
  recipient: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 10,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  recipientValue: { flex: 1 },
  emailLabel: { minWidth: 38 },
  recipientToggles: { flexDirection: "row", alignItems: "center", gap: 10 },
  message: { minHeight: 72, textAlignVertical: "top" },
  footer: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  action: { alignSelf: "center" },
  counter: { marginEnd: "auto", fontVariant: ["tabular-nums"] },
  error: { paddingHorizontal: 16, paddingBottom: 12 },
});
