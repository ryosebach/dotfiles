import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View, type TextInput as NativeTextInput } from "react-native";
import { draftRevision, dropDraft, readDraft, replyDraft, writeDraft } from "./drafts";
import { Button, FIELD_RESET, isAltEnter, isCmdEnter, isPlainEscape, isSuggestKey, useFieldFocus, type Theme } from "./parts";
import type { ReviewActions } from "./queries";
import { insertBlock, suggestionBlock } from "./suggestion";
import { onNextPointerRelease, placeCaret, pointerUi } from "./web";

/**
 * A comment box. Its text lives in the draft store until it is saved or cancelled. With a keyboard,
 * Enter saves and Shift+Enter starts a new line. Esc closes the box and keeps the text, which comes
 * back when the line is opened again; the キャンセル button throws it away. Keys that end a Japanese
 * input conversion (Enter, Esc) only end the conversion.
 *
 * A `foldable` box stays on screen, as GitHub's reply field does: one line without its buttons until
 * it has the focus or text, and it does not take the focus when it appears. Esc leaves it.
 */
export function Composer({
  theme,
  indent,
  title,
  draftKey,
  initial = "",
  submitLabel,
  busy,
  onSubmit,
  onAsk,
  askLabel = "エージェントに聞く",
  asking = false,
  suggestion = null,
  noun = "コメント",
  onSendNow,
  foldable = false,
  submitKey = "Enter",
  focusRequest = 0,
  onFocusRequestDone,
  onClose,
}: {
  theme: Theme;
  indent: number;
  title?: string;
  draftKey: string;
  initial?: string;
  submitLabel: string;
  busy: boolean;
  /** Saves the text. A rejection leaves the box open with the cursor back in it. */
  onSubmit: (text: string) => Promise<unknown>;
  /** Sends the text to the pre-review agent instead of GitHub. Missing where there is no agent to ask. */
  onAsk?: (text: string) => Promise<unknown>;
  askLabel?: string;
  asking?: boolean;
  /**
   * The new file's lines the comment is on, as they read now, for a suggested change (GitHub's
   * `suggestion` block) to start from. Null where no suggestion can go, such as the old file's lines.
   */
  suggestion?: readonly string[] | null;
  /** What the box holds, for its placeholder and its label. */
  noun?: string;
  /**
   * Publishes the text at once, past the pending review. It has a button and no key, as everyone
   * sees what it sends. A rejection leaves the box open, as for `onSubmit`.
   */
  onSendNow?: (text: string) => Promise<unknown>;
  foldable?: boolean;
  /** "⌘Enter" for a box whose text everyone sees at once; Enter then starts a new line. */
  submitKey?: "Enter" | "⌘Enter";
  /**
   * Asks the field to take the focus, with the caret at the end, as when a quote was put in from
   * outside. Any number but 0 asks; `onFocusRequestDone` says it was done, so the box does not take
   * the focus again when it is drawn again.
   */
  focusRequest?: number;
  onFocusRequestDone?: () => void;
  /** Closes the box; a foldable box is made empty again. */
  onClose: () => void;
}) {
  const [text, setText] = useState(() => readDraft(draftKey) ?? initial);
  const inputRef = useRef<NativeTextInput>(null);
  // Where the caret is, for a suggestion to go in there; at the end until the field says.
  const caret = useRef<number | null>(null);
  const focus = useFieldFocus(theme);
  // Pressing a button takes the focus from the field first. Until the press is over, a folded box
  // stays open, or the button would go before it is pressed.
  const [pressing, setPressing] = useState(false);
  const open = !foldable || focus.focused || text !== "" || pressing;
  const blank = text.trim() === "";
  const publishes = submitKey === "⌘Enter";
  useEffect(() => {
    if (!focusRequest) return;
    inputRef.current?.focus();
    placeCaret(inputRef.current, text.length);
    onFocusRequestDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new request moves the focus, not new text
  }, [focusRequest]);
  const holdOpen = () => {
    setPressing(true);
    // After the click that follows the release, which is what presses the button.
    onNextPointerRelease(() => setTimeout(() => setPressing(false), 0));
  };
  const change = (value: string) => {
    setText(value);
    writeDraft(draftKey, value);
  };
  const cancel = () => {
    dropDraft(draftKey);
    onClose();
  };
  // Alt+Enter asks the agent. The field still reports the same Enter as a submit right after, and
  // that one must not add a GitHub comment as well.
  const askedByKey = useRef(false);
  const submit = () => {
    if (askedByKey.current) {
      askedByKey.current = false;
      return;
    }
    if (busy || blank) return;
    // Enter blurs the field before saving; after a failure the next keys belong in the field again.
    onSubmit(text).catch(() => inputRef.current?.focus());
  };
  const sendNow = () => {
    if (!onSendNow || busy || blank) return;
    onSendNow(text).catch(() => inputRef.current?.focus());
  };
  // A suggested change of the lines, put in where the caret is, with the caret left on its last line.
  const suggest = () => {
    if (!suggestion) return;
    const next = insertBlock(text, caret.current ?? text.length, suggestionBlock(suggestion));
    change(next.text);
    caret.current = next.caret;
    inputRef.current?.focus();
    placeCaret(inputRef.current, next.caret);
  };
  const ask = () => {
    if (!onAsk || asking || blank) return;
    // A question is not a comment: once it is sent, the box closes and its text goes.
    onAsk(text).then(
      () => {
        dropDraft(draftKey);
        onClose();
      },
      () => inputRef.current?.focus(),
    );
  };
  return (
    <View style={{ marginLeft: indent, marginRight: indent > 0 ? 8 : 0, marginVertical: 6, gap: 8 }}>
      {title ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>{title}</Text> : null}
      <TextInput
        ref={inputRef}
        {...focus.focusProps}
        value={text}
        onChangeText={change}
        multiline
        autoFocus={!foldable}
        // On the web a multi-line field submits on Enter and keeps Shift+Enter for new lines. It
        // ignores the Enter that confirms a Japanese input conversion.
        blurOnSubmit={pointerUi && !publishes}
        onSubmitEditing={pointerUi && !publishes ? submit : undefined}
        onSelectionChange={(event) => {
          caret.current = event.nativeEvent.selection.start;
        }}
        onKeyPress={(event) => {
          if (isPlainEscape(event)) {
            if (foldable) inputRef.current?.blur();
            else onClose();
          } else if (suggestion && isSuggestKey(event)) {
            event.preventDefault();
            suggest();
          } else if (publishes && isCmdEnter(event)) {
            event.preventDefault();
            submit();
          } else if (onAsk && isAltEnter(event)) {
            askedByKey.current = true;
            event.preventDefault();
            ask();
            // Without a submit after it, the flag must not hold back the next plain Enter.
            setTimeout(() => {
              askedByKey.current = false;
            }, 0);
          }
        }}
        placeholder={
          !open
            ? `${noun}を書く`
            : publishes
              ? pointerUi
                ? `${noun}（⌘Enter で送信、すぐに公開されます。Enter で改行、Esc で閉じる）`
                : `${noun}（送信すると、すぐに公開されます）`
              : pointerUi
                ? onAsk
                  ? `${noun}（Enter で追加、⌥Enter でエージェントに聞く、Shift+Enter で改行、Esc で閉じる）`
                  : `${noun}（Enter で追加、Shift+Enter で改行、Esc で閉じる）`
                : `${noun}（送信するまで自分にしか見えません）`
        }
        placeholderTextColor={theme.colors.foregroundMuted}
        accessibilityLabel={noun}
        style={{
          ...FIELD_RESET,
          minHeight: open ? 80 : 36,
          padding: 8,
          borderWidth: 1,
          borderColor: focus.borderColor,
          borderRadius: 8,
          color: theme.colors.foreground,
          backgroundColor: theme.colors.surface0,
          fontSize: theme.fontSize?.base ?? 14,
          textAlignVertical: "top",
        }}
      />
      {open ? (
        <View
          {...(foldable && pointerUi ? { onPointerDown: holdOpen } : {})}
          style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}
        >
          {suggestion ? (
            <>
              <Button theme={theme} icon="FileDiff" label="変更を提案" hint={pointerUi ? "⌘G" : undefined} onPress={suggest} />
              <View style={{ flex: 1 }} />
            </>
          ) : null}
          <Button theme={theme} icon="X" label="キャンセル" onPress={cancel} />
          {onAsk ? (
            <Button
              theme={theme}
              icon="Sparkles"
              label={asking ? "送信中" : askLabel}
              disabled={asking || blank}
              hint={pointerUi ? "⌥Enter" : undefined}
              onPress={ask}
            />
          ) : null}
          {onSendNow ? (
            <Button theme={theme} icon="Send" label={busy ? "送信中" : "すぐに送る"} disabled={busy || blank} onPress={sendNow} />
          ) : null}
          <Button
            theme={theme}
            icon={publishes ? "Send" : "MessageSquarePlus"}
            label={busy ? (publishes ? "送信中" : "保存中") : submitLabel}
            active
            disabled={busy || blank}
            hint={pointerUi ? submitKey : undefined}
            onPress={submit}
          />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The reply field under a review thread, always there, as on GitHub: one line until it is used.
 * Enter adds the reply to the user's pending review, which only the user sees until the review is
 * sent. Without a pending review, すぐに送る also publishes the reply on its own, as GitHub's "Add
 * single comment" does. What is written stays in the draft store while the app runs. "引用して返信"
 * on a comment of the thread puts its quote in the draft, which draws the field again with it, and
 * asks for the focus.
 */
export function ThreadReply({
  theme,
  threadId,
  actions,
  pendingReview,
  suggestion = null,
  focusRequest = 0,
  onFocusRequestDone,
}: {
  theme: Theme;
  threadId: string;
  actions: ReviewActions;
  /** The user has comments waiting in a pending review, so a reply can only go there. */
  pendingReview: boolean;
  /** The new file's lines of the thread, for a suggested change in the reply. */
  suggestion?: readonly string[] | null;
  focusRequest?: number;
  onFocusRequestDone?: () => void;
}) {
  const draftKey = replyDraft(threadId);
  // Sent or thrown away, the field starts over: empty, folded, and out of focus.
  const [round, setRound] = useState(0);
  const startOver = () => setRound((value) => value + 1);
  const send = (mode: "review" | "now") => (text: string) =>
    actions.reply.mutateAsync({ threadId, body: text, mode }).then(() => {
      dropDraft(draftKey);
      startOver();
    });
  return (
    <Composer
      key={`${round}#${draftRevision(draftKey)}`}
      theme={theme}
      indent={0}
      foldable
      noun="返信"
      draftKey={draftKey}
      submitLabel="返信を追加"
      busy={actions.reply.isPending}
      suggestion={suggestion}
      focusRequest={focusRequest}
      onFocusRequestDone={onFocusRequestDone}
      onClose={startOver}
      onSubmit={send("review")}
      onSendNow={pendingReview ? undefined : send("now")}
    />
  );
}

/**
 * The comment box of the conversation, GitHub's box at the foot of a pull request: a comment on the
 * pull request as a whole. GitHub publishes it at once, so only ⌘Enter or the button sends it, and
 * Enter starts a new line. "引用して返信" on a comment puts its quote in the draft and asks for the
 * focus; the draft's revision draws the box again with the quote in it.
 */
export function PrCommentBox({
  theme,
  draftKey,
  actions,
  focusRequest,
  onFocusRequestDone,
}: {
  theme: Theme;
  draftKey: string;
  actions: ReviewActions;
  focusRequest: number;
  onFocusRequestDone: () => void;
}) {
  // Sent or thrown away, the box starts over: empty, folded, and out of focus.
  const [round, setRound] = useState(0);
  const startOver = () => setRound((value) => value + 1);
  return (
    <Composer
      key={`${round}#${draftRevision(draftKey)}`}
      theme={theme}
      indent={0}
      foldable
      noun="コメント"
      draftKey={draftKey}
      submitKey="⌘Enter"
      submitLabel="コメントする"
      busy={actions.comment.isPending}
      focusRequest={focusRequest}
      onFocusRequestDone={onFocusRequestDone}
      onClose={startOver}
      onSubmit={(text) =>
        actions.comment.mutateAsync({ body: text }).then(() => {
          dropDraft(draftKey);
          startOver();
        })
      }
    />
  );
}

/** "引用して返信", as GitHub's "Quote reply": puts a quote of a comment in the box that answers it. */
export function QuoteButton({ theme, onPress }: { theme: Theme; onPress: () => void }) {
  const small = theme.fontSize?.sm ?? 12;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 3, opacity: pressed ? 0.6 : 1 })}
    >
      <Icon name="Quote" size={small} color={theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>引用して返信</Text>
    </Pressable>
  );
}
