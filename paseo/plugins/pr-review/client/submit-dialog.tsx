import { useActionHandler, useActionScope } from "@getpaseo/plugin/client";
import { Modal, Shortcut, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { PrRef, ReviewEvent } from "../shared/contracts";
import { ACTIONS, SCOPES } from "./actions";
import { Button, FIELD_RESET, useFieldFocus, type Theme } from "./parts";
import type { ReviewActions } from "./queries";

const EVENTS: { event: ReviewEvent; icon: string; label: string }[] = [
  { event: "COMMENT", icon: "MessageSquare", label: "コメントだけ" },
  { event: "APPROVE", icon: "Check", label: "承認" },
  { event: "REQUEST_CHANGES", icon: "CircleAlert", label: "変更を依頼" },
];

/** Publishes the review. The body unmounts when the dialog closes, so every opening starts over. */
export function SubmitDialog({
  theme,
  prRef,
  pending,
  actions,
  open,
  initialEvent,
  onClose,
}: {
  theme: Theme;
  prRef: PrRef;
  pending: number;
  actions: ReviewActions;
  open: boolean;
  /** The kind of review the dialog starts with: S opens it on a comment, Shift+S on an approval. */
  initialEvent: ReviewEvent;
  onClose: () => void;
}) {
  return (
    <Modal title="レビューを送信" open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <Modal.Content>
        {/* Mounted only while open, so Cmd+Enter cannot publish anything with the dialog closed. */}
        {open ? <SubmitBody theme={theme} prRef={prRef} pending={pending} actions={actions} initialEvent={initialEvent} onClose={onClose} /> : null}
      </Modal.Content>
    </Modal>
  );
}

/**
 * Starts on "コメントだけ", which neither approves nor blocks the pull request. Approving is always
 * a deliberate choice, since an approval can merge a pull request that has auto-merge turned on.
 */
function SubmitBody({
  theme,
  prRef,
  pending,
  actions,
  initialEvent,
  onClose,
}: {
  theme: Theme;
  prRef: PrRef;
  pending: number;
  actions: ReviewActions;
  initialEvent: ReviewEvent;
  onClose: () => void;
}) {
  const [event, setEvent] = useState<ReviewEvent>(initialEvent);
  const [body, setBody] = useState("");
  const bodyFocus = useFieldFocus(theme);
  const small = theme.fontSize?.sm ?? 12;
  const busy = actions.submit.isPending;
  // GitHub refuses a plain comment review that has neither line comments nor a body.
  const empty = event === "COMMENT" && pending === 0 && body.trim() === "";
  const canSend = !empty && !busy;
  const send = () => {
    if (canSend) actions.submit.mutate({ event, body, expectedComments: pending }, { onSuccess: onClose });
  };

  // Cmd+Shift+Enter approves, from a comment or an approval; an approval needs no text or comments.
  // With a change request picked it does nothing, so a slip of Shift never approves those words.
  const canApprove = !busy && event !== "REQUEST_CHANGES";
  const approve = () => {
    if (!canApprove) return;
    setEvent("APPROVE");
    actions.submit.mutate({ event: "APPROVE", body, expectedComments: pending }, { onSuccess: onClose });
  };

  // A scope inside the dialog stays active while it is open; the review screen's keys do not.
  const scope = useActionScope(SCOPES.submit);
  useActionHandler(ACTIONS.reviewSend.id, send, { scope, enabled: canSend });
  useActionHandler(ACTIONS.reviewSendApprove.id, approve, { scope, enabled: canApprove });

  return (
    <>
      <Text style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14, lineHeight: 20 }}>
        {`${prRef.owner}/${prRef.repo} #${prRef.number} に、送信前のコメント ${pending} 件をまとめて送ります。`}
        {"送信すると、PR を見られる人すべてに公開されます。"}
      </Text>
      <TextInput
        {...bodyFocus.focusProps}
        value={body}
        onChangeText={setBody}
        multiline
        autoFocus
        placeholder="全体へのコメント（任意。⌘Enter で送信）"
        placeholderTextColor={theme.colors.foregroundMuted}
        accessibilityLabel="全体へのコメント"
        style={{
          ...FIELD_RESET,
          minHeight: 96,
          padding: 8,
          borderWidth: 1,
          borderColor: bodyFocus.borderColor,
          borderRadius: 8,
          color: theme.colors.foreground,
          backgroundColor: theme.colors.surface0,
          fontSize: theme.fontSize?.base ?? 14,
          textAlignVertical: "top",
        }}
      />
      <View style={{ gap: 6 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>送り方</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {EVENTS.map((option) => (
            <Button
              key={option.event}
              theme={theme}
              icon={option.icon}
              label={option.label}
              active={event === option.event}
              onPress={() => setEvent(option.event)}
            />
          ))}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Shortcut action={ACTIONS.reviewSendApprove.id} />
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>承認として送信（「変更を依頼」を選んでいるときは効かない）</Text>
        </View>
        {event === "APPROVE" ? (
          <Text style={{ color: theme.colors.statusWarning, fontSize: small }}>
            承認すると、自動マージが設定された PR はそのままマージされることがあります。
          </Text>
        ) : null}
        {empty ? (
          <Text style={{ color: theme.colors.statusWarning, fontSize: small }}>
            送信前のコメントがないときは、全体へのコメントを書いてください。
          </Text>
        ) : null}
      </View>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button theme={theme} icon="X" label="キャンセル" onPress={onClose} />
        <Button
          theme={theme}
          icon="Send"
          label={busy ? "送信中" : "送信する"}
          active
          disabled={!canSend}
          shortcut={ACTIONS.reviewSend.id}
          onPress={send}
        />
      </View>
    </>
  );
}
