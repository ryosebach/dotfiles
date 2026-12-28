import { useActionScope, useAgent, useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, Modal, ProviderIcon, Shortcut, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Pressable, Text, View, type TextInput as NativeTextInput } from "react-native";
import {
  LIMITS,
  answerJobRpc,
  checkItemRpc,
  putOff,
  waitsOnUser,
  type AgentRecord,
  type Check,
  type HistoryEntry,
  type Job,
} from "../shared/board";
import { dayLabel } from "../shared/day";
import { ACTIONS, SCOPES, type ActionSpec } from "./actions";
import { DayPicker, SmallButton } from "./day-picker";
import { registerVoiceJob } from "./door";
import { AGENT_STATUS_LABELS, errorText, shortTime } from "./format";
import { Key, KeyHint, KeysOnFill } from "./keys";
import { LinkRows, NoteText, mainLink, openLink, openableLinks, useChat, type Navigation } from "./links";
import { STATE_STYLES, stateTone, type Tone } from "./palette";
import { Reason } from "./reason";
import { cleanDetail } from "./safe-text";
import { reasonOf, refKey } from "./today-data";
import { usePlanMove, useToday } from "./use-board";
import { detailInFront, editingText, focusOn, leaveText, scrollTo, visibleJobText, widenDialog } from "./web";

/** The detail view's width on a wide window, where Paseo would keep it at 520 pixels. */
const WIDE_DIALOG = 880;

type Theme = PluginWorkspacePanelProps["theme"];

/** Going through several jobs in the detail view: where this one stands, and the ways on to the next. */
export type Flow = {
  position: number;
  total: number;
  /** True when no job follows. */
  last: boolean;
  /** Goes on once the job is dealt with: ticked done, replied to or put off. */
  onHandled: () => void;
  /** Goes on and leaves the job as it is. */
  onSkip: () => void;
  /** Goes back to the job before, given when one still waits. */
  onBack?: () => void;
  /** Takes the last tick back and returns to its job, given while there is one to take back. */
  onUndo?: () => void;
};

/**
 * The detail view of a job, opened from its card: the AI's reason for its place in the day's plan,
 * the note, the detail as Markdown, the checklist the user ticks, the links, a field to reply to the
 * agent while the job waits on the user, the agent in charge with a button to open its chat, the
 * latest state changes, and buttons that put the job off and mark it done, or take that back. With
 * `flow`, the view goes on to the next job once this one is dealt with, instead of closing. Each of
 * these has a key, shown beside its button, and `onStep` goes to the next job by its key.
 */
export function JobDetail({
  hostId,
  job,
  onClose,
  focusAnswer,
  compact,
  workspaceId,
  repo,
  theme,
  navigation,
  onTick,
  onUndo,
  onStep,
  flow,
}: {
  hostId: string;
  job: Job;
  onClose: () => void;
  /** Puts the cursor in the reply field, as the card's reply button asks. */
  focusAnswer: boolean;
  /** True on a narrow window, where the view is a sheet; on a wide one, the view is widened. */
  compact: boolean;
  workspaceId: string;
  repo: string | null;
  theme: Theme;
  navigation: Navigation;
  /** Marks the job done; given only while it waits on the user. */
  onTick?: () => void;
  /** Puts the job back as it was before the user ticked it done; given only for such a job. */
  onUndo?: () => void;
  /** Goes to the next job of the page, or to the one before it. */
  onStep?: (step: 1 | -1) => boolean;
  flow?: Flow;
}) {
  const onHandled = flow?.onHandled ?? onClose;
  const reason = reasonOf(job, useToday());
  const tone = useMemo(() => stateTone(job.state, theme.colors), [job.state, theme]);
  const { label, icon } = STATE_STYLES[job.state];
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  const muted = theme.colors.foregroundMuted;
  const detail = useMemo(() => (job.detail ? cleanDetail(job.detail, repo) : ""), [job.detail, repo]);
  const links = useMemo(() => openableLinks(job.links, navigation), [job.links, navigation]);
  const link = mainLink(links);
  const chat = useChat(job.agent?.id, workspaceId, navigation);
  // Any view inside the dialog finds it; the first row is at hand. Paseo may draw the content a
  // moment after the view opens, so the dialog is widened when the row is drawn, not on mount.
  const restoreWidth = useRef<() => void>(() => {});
  const top = useRef<View>(null);
  const first = useCallback(
    (node: View | null) => {
      top.current = node;
      restoreWidth.current();
      restoreWidth.current = node && !compact ? widenDialog(node, WIDE_DIALOG) : () => {};
    },
    [compact],
  );
  const next: (() => boolean | void) | undefined = flow ? flow.onSkip : onStep && (() => onStep(1));
  const previous: (() => boolean | void) | undefined = flow ? flow.onBack : onStep && (() => onStep(-1));
  return (
    <Modal
      title={`#${job.id} ${job.title}`}
      icon={<Icon name={icon} size={18} color={tone.label} />}
      open
      onOpenChange={(open) => {
        if (open) return;
        // Paseo closes the dialog on Escape, also from a field. There, Escape only leaves the field.
        if (leaveText()) focusOn(top.current);
        else onClose();
      }}
    >
      <Modal.Content key={refKey({ workspaceId, id: job.id })}>
        <DetailKeys top={top} hostId={hostId} workspaceId={workspaceId} id={job.id} title={job.title}
          move={action => {
            if (editingText() || !detailInFront(top.current)) return false;
            const run: (() => boolean | void) | undefined = action === "close" ? onClose : action === "next" ? next : previous;
            return !!run && run() !== false;
          }} />
        <View
          ref={first}
          tabIndex={-1}
          style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, outlineWidth: 0 }}
        >
          {flow ? (
            <Text style={{ color: theme.colors.foreground, fontSize: small, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
              {`${flow.position} / ${flow.total}`}
            </Text>
          ) : null}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 8,
              paddingVertical: 2,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: tone.border,
              backgroundColor: tone.background,
            }}
          >
            <Icon name={icon} size={12} color={tone.label} />
            <Text testID="job-voice-text" style={{ color: tone.label, fontSize: small, fontWeight: "600" }}>{label}</Text>
          </View>
          <Text style={{ color: muted, fontSize: small }}>{shortTime(job.updatedAt)} に更新</Text>
          {job.state === "done" && job.checkedByUser ? <Text style={{ color: muted, fontSize: small }}>あなたが確認済み</Text> : null}
          {next ? (
            <>
              <View style={{ flexGrow: 1 }} />
              {flow?.onUndo ? (
                <KeyHint theme={theme} actions={[ACTIONS.undo]}>
                  直前の完了を戻す
                </KeyHint>
              ) : null}
              <KeyHint theme={theme} actions={[ACTIONS.detailPrevious, ACTIONS.detailNext]}>
                前後のジョブ
              </KeyHint>
              <Key action={ACTIONS.detailNext} run={() => { next(); }} />
              <Key action={ACTIONS.detailPrevious} run={() => { previous?.(); }} />
            </>
          ) : null}
        </View>
        {reason ? <Reason text={reason} theme={theme} /> : null}
        {job.note !== "" ? (
          <View testID="job-voice-text">
            <NoteText note={job.note} repo={repo} color={theme.colors.foreground} linkColor={tone.label} fontSize={base} />
          </View>
        ) : null}
        {detail !== "" ? (
          <Section title="説明" icon="FileText" theme={theme}>
            <View testID="job-voice-text"><Markdown>{detail}</Markdown></View>
          </Section>
        ) : null}
        {job.checks?.length ? (
          <Checklist job={job} checks={job.checks} workspaceId={workspaceId} theme={theme} />
        ) : null}
        {links.length > 0 ? (
          <Section title="リンク" icon="Link" theme={theme} trailing={<Shortcut action={ACTIONS.link.id} />}>
            {link ? <Key action={ACTIONS.link} run={() => openLink(link, navigation, onClose)} /> : null}
            <LinkRows links={links} navigation={navigation} theme={theme} onLeave={onClose} />
          </Section>
        ) : null}
        {waitsOnUser(job.state) && job.agent ? (
          <AnswerBox
            job={job}
            agent={job.agent}
            workspaceId={workspaceId}
            theme={theme}
            borderColor={tone.border}
            autoFocus={focusAnswer}
            onSent={onHandled}
          />
        ) : null}
        <Section title="担当" icon="Bot" theme={theme}>
          {chat ? (
            <Key
              action={ACTIONS.chat}
              run={() => {
                onClose();
                chat();
              }}
            />
          ) : null}
          {job.agent ? (
            <AgentLine
              record={job.agent}
              theme={theme}
              onOpen={
                navigation
                  ? (agentId) => {
                      onClose();
                      navigation.openAgent({ agentId });
                    }
                  : undefined
              }
            />
          ) : (
            <Text style={{ color: muted, fontSize: small }}>記録がありません</Text>
          )}
        </Section>
        {job.history?.length ? (
          <Section title="変化" icon="History" theme={theme}>
            {[...job.history].reverse().map((entry, index) => (
              <HistoryLine key={index} entry={entry} owner={job.agent} theme={theme} />
            ))}
          </Section>
        ) : null}
        {waitsOnUser(job.state) ? <PutOff job={job} workspaceId={workspaceId} theme={theme} onHandled={onHandled} /> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
          {flow ? (
            <FootButton
              icon="ArrowRight"
              label={flow.last ? "このままにして終わる" : "このままにして次へ"}
              accessibilityLabel={flow.last ? "このままにして終わる" : "このままにして次のジョブへ"}
              shortcut={ACTIONS.detailNext}
              tone={{ label: theme.colors.foreground, border: theme.colors.border, background: "transparent" }}
              fontSize={base}
              onPress={flow.onSkip}
            />
          ) : null}
          {onTick ? (
            <FootButton
              icon="CircleCheck"
              label="完了にする"
              accessibilityLabel={`ジョブ ${job.id} を完了にする`}
              action={ACTIONS.done}
              tone={tone}
              fontSize={base}
              onPress={() => {
                onTick();
                onHandled();
              }}
            />
          ) : null}
          {onUndo ? (
            <FootButton
              icon="Undo2"
              label="完了を取り消す"
              accessibilityLabel={`ジョブ ${job.id} の完了を取り消す`}
              action={ACTIONS.undo}
              tone={tone}
              fontSize={base}
              onPress={() => {
                onUndo();
                onClose();
              }}
            />
          ) : flow?.onUndo ? (
            <Key action={ACTIONS.undo} run={flow.onUndo} />
          ) : null}
        </View>
      </Modal.Content>
    </Modal>
  );
}

/**
 * Turns the keys of the detail view on, and starts it with the focus on its first row: Paseo would
 * put it on the button that closes the view, which a second Enter would then press. From there the
 * arrows and Space scroll the view.
 */
function DetailKeys({ top, hostId, workspaceId, id, title, move }: {
  top: RefObject<View | null>; hostId: string; workspaceId: string; id: number; title: string;
  move: (action: "next" | "previous" | "close") => boolean;
}) {
  useActionScope(SCOPES.job);
  const active = useActionScope(SCOPES.detail) !== null;
  useLayoutEffect(() => {
    if (!active) return;
    return registerVoiceJob(() => {
      const text = visibleJobText(top.current, title);
      return text === null ? null : { kind: "job", hostId, workspaceId, number: id, text };
    }, { hostId, workspaceId, move });
  }, [active, top, hostId, workspaceId, id, title, move]);
  useEffect(() => focusOn(top.current), [top]);
  return null;
}

/**
 * Puts a job off until a day, or, for one already put off, says until when and takes it back. The
 * days have keys only once their own key is pressed, so that no single digit puts a job off.
 */
function PutOff({ job, workspaceId, theme, onHandled }: { job: Job; workspaceId: string; theme: Theme; onHandled: () => void }) {
  const today = useToday();
  const { move, pending } = usePlanMove(workspaceId, job.id);
  const [keys, setKeys] = useState(false);
  const box = useRef<View>(null);
  const base = theme.fontSize?.base ?? 14;
  if (putOff(job, today) && job.later) {
    return (
      <Section title="あとで" icon="CalendarDays" theme={theme}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: base }}>{`${dayLabel(job.later, today)}まで、待ちから外しています。`}</Text>
          <SmallButton theme={theme} label="いま待ちに戻す" disabled={pending} shortcut={ACTIONS.undo} onPress={() => move({ to: "now" })} />
          {pending ? null : <Key action={ACTIONS.undo} run={() => move({ to: "now" })} />}
        </View>
      </Section>
    );
  }
  return (
    <Section
      title="あとでにする（その日か、エージェントが動かすまで待ちから外れます）"
      icon="CalendarDays"
      theme={theme}
      trailing={keys ? null : <Shortcut action={ACTIONS.later.id} />}
    >
      <Key
        action={ACTIONS.later}
        run={() => {
          setKeys((on) => !on);
          scrollTo(box.current);
        }}
      />
      <View ref={box}>
        <DayPicker
          theme={theme}
          today={today}
          disabled={pending}
          keys={keys}
          onPick={(until) => {
            move({ to: "later", until });
            onHandled();
          }}
        />
      </View>
    </Section>
  );
}

/** A button at the foot of the detail view, which the keys of `action` press as well. */
function FootButton({
  icon,
  label,
  accessibilityLabel,
  action,
  shortcut = action,
  tone,
  fontSize,
  onPress,
}: {
  icon: string;
  label: string;
  accessibilityLabel: string;
  action?: ActionSpec;
  /** The action whose keys to show, where something else answers them. */
  shortcut?: ActionSpec;
  tone: Tone;
  fontSize: number;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: tone.border,
        backgroundColor: tone.background,
      }}
    >
      <Icon name={icon} size={16} color={tone.label} />
      <Text style={{ color: tone.label, fontSize, fontWeight: "600" }}>{label}</Text>
      {shortcut ? <Shortcut action={shortcut.id} /> : null}
      {action ? <Key action={action} run={onPress} /> : null}
    </Pressable>
  );
}

function Section({ title, icon, theme, trailing, children }: { title: string; icon: string; theme: Theme; trailing?: ReactNode; children: ReactNode }) {
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name={icon} size={14} color={theme.colors.foregroundMuted} />
        <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: small, fontWeight: "700" }}>{title}</Text>
        {trailing}
      </View>
      {children}
    </View>
  );
}

const checkKey = (index: number, text: string) => `${index}:${text}`;

/**
 * The checklist the user ticks. A tick shows at once and stays until the board has it, or goes
 * back when the daemon refuses it.
 */
function Checklist({ job, checks, workspaceId, theme }: { job: Job; checks: readonly Check[]; workspaceId: string; theme: Theme }) {
  const checkItem = useRpc(checkItemRpc);
  const toast = useToast();
  const [wanted, setWanted] = useState<ReadonlyMap<string, boolean>>(new Map());
  const forget = (key: string) =>
    setWanted((current) => {
      if (!current.has(key)) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });
  const mutation = useMutation({
    mutationFn: (input: { index: number; text: string; done: boolean }) => checkItem({ workspaceId, id: job.id, ...input }),
    onError: (error, input) => {
      forget(checkKey(input.index, input.text));
      toast.error(errorText(error));
    },
  });
  // Ticks the board now shows, or whose item changed, need no holding.
  useEffect(() => {
    setWanted((current) => {
      let next: Map<string, boolean> | null = null;
      for (const [key, done] of current) {
        const index = Number(key.slice(0, key.indexOf(":")));
        const item = checks[index];
        if (!item || checkKey(index, item.text) !== key || item.done === done) {
          next ??= new Map(current);
          next.delete(key);
        }
      }
      return next ?? current;
    });
  }, [checks]);
  const shown = checks.map((item, index) => wanted.get(checkKey(index, item.text)) ?? item.done);
  const toggle = (index: number) => {
    const { text } = checks[index];
    const done = !shown[index];
    setWanted((current) => new Map(current).set(checkKey(index, text), done));
    mutation.mutate({ index, text, done });
  };
  const open = shown.indexOf(false);
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  return (
    <Section
      title="確かめること"
      icon="ListChecks"
      theme={theme}
      trailing={
        <>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, fontVariant: ["tabular-nums"] }}>
            {shown.filter(Boolean).length}/{checks.length}
          </Text>
          {open >= 0 ? <Shortcut action={ACTIONS.check.id} /> : null}
        </>
      }
    >
      {open >= 0 ? <Key action={ACTIONS.check} run={() => toggle(open)} /> : null}
      {checks.map((item, index) => {
        const done = shown[index];
        return (
          <Pressable
            key={checkKey(index, item.text)}
            testID={done ? "job-voice-checked" : "job-voice-unchecked"}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: done }}
            accessibilityLabel={item.text}
            onPress={() => toggle(index)}
            style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 2 }}
          >
            <Icon name={done ? "SquareCheck" : "Square"} size={18} color={done ? theme.colors.statusSuccess : theme.colors.foregroundMuted} />
            <Text
              style={{
                flex: 1,
                color: done ? theme.colors.foregroundMuted : theme.colors.foreground,
                fontSize: base,
                lineHeight: base + 6,
                textDecorationLine: done ? "line-through" : "none",
              }}
            >
              {item.text}
            </Text>
          </Pressable>
        );
      })}
    </Section>
  );
}

/** An agent's title as the app knows it now, or as the board recorded it when the agent is gone. */
function useAgentTitle(id: string | null, recorded: string | null): string {
  const live = useAgent(id ?? "", (agent) => agent.title);
  return live || recorded || (id ? `エージェント ${id.slice(0, 8)}` : "あなた");
}

/**
 * The agent in charge, with what it is doing. `onOpen` opens its chat: given only where the app can
 * navigate, and offered only while the app knows the agent.
 */
function AgentLine({ record, theme, onOpen }: { record: AgentRecord; theme: Theme; onOpen?: (agentId: string) => void }) {
  const title = useAgentTitle(record.id, record.title);
  const provider = useAgent(record.id, (agent) => agent.provider);
  const status = useAgent(record.id, (agent) => agent.status);
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {provider ? <ProviderIcon provider={provider} size={16} /> : <Icon name="Bot" size={16} color={theme.colors.foregroundMuted} />}
      <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: base }}>
        {title}
      </Text>
      <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: small }}>
        {status ? (AGENT_STATUS_LABELS[status] ?? status) : "アプリに見当たりません"}
      </Text>
      {onOpen && status ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${title}のチャットを開く`}
          onPress={() => onOpen(record.id)}
          hitSlop={4}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 10,
            paddingVertical: 4,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: theme.colors.border,
          }}
        >
          <Icon name="MessageSquare" size={14} color={theme.colors.foreground} />
          <Text style={{ color: theme.colors.foreground, fontSize: small, fontWeight: "600" }}>開く</Text>
          <Shortcut action={ACTIONS.chat.id} />
        </Pressable>
      ) : null}
    </View>
  );
}

function HistoryLine({ entry, owner, theme }: { entry: HistoryEntry; owner: AgentRecord | undefined; theme: Theme }) {
  const who = useAgentTitle(entry.by, entry.by !== null && entry.by === owner?.id ? owner.title : null);
  const tone = useMemo(() => stateTone(entry.state, theme.colors), [entry.state, theme]);
  const { label, icon } = STATE_STYLES[entry.state];
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, fontVariant: ["tabular-nums"], minWidth: 74 }}>
        {shortTime(entry.at)}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, minWidth: 72 }}>
        <Icon name={icon} size={12} color={tone.label} />
        <Text style={{ color: tone.label, fontSize: small, fontWeight: "600" }}>{label}</Text>
      </View>
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: theme.colors.foregroundMuted, fontSize: small }}>
        {entry.answered ? `${who}（返事を送った）` : entry.undone ? `${who}（完了を取り消した）` : who}
      </Text>
    </View>
  );
}

/** Replies begun and not sent, by `refKey` of their job, for as long as the app runs. */
const drafts = new Map<string, string>();

/**
 * A field to reply to the agent in charge while the job waits on the user: the answer to its
 * question, or what to change in a result to check. The daemon sends the reply to the agent, after
 * its running turn if there is one, and moves the job back to running. Sent, the view closes; on a
 * failure, the text stays for another try. A reply the user leaves unsent is there again the next
 * time, as when they look at another job first.
 */
function AnswerBox({
  job,
  agent,
  workspaceId,
  theme,
  borderColor,
  autoFocus,
  onSent,
}: {
  job: Job;
  agent: AgentRecord;
  workspaceId: string;
  theme: Theme;
  borderColor: string;
  autoFocus: boolean;
  onSent: () => void;
}) {
  const answer = useRpc(answerJobRpc);
  const toast = useToast();
  const title = useAgentTitle(agent.id, agent.title);
  const key = refKey({ workspaceId, id: job.id });
  const [text, setText] = useState(() => drafts.get(key) ?? "");
  const [focused, setFocused] = useState(false);
  const field = useRef<NativeTextInput>(null);
  // Focused once the view has opened: a field focused while the view opens can lose the focus to it.
  useEffect(() => {
    if (!autoFocus) return;
    const timer = setTimeout(() => field.current?.focus(), 150);
    return () => clearTimeout(timer);
  }, [autoFocus]);
  const mutation = useMutation({
    mutationFn: (value: string) => answer({ workspaceId, id: job.id, text: value }),
    onSuccess: () => {
      drafts.delete(key);
      toast.show(`ジョブ ${job.id} の返事を送りました`, { variant: "success" });
      onSent();
    },
    onError: (error) => toast.error(errorText(error)),
  });
  const value = text.trim();
  const ready = value !== "" && !mutation.isPending;
  const send = () => {
    if (ready) mutation.mutate(value);
  };
  const asking = job.state === "needs-you";
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  const muted = theme.colors.foregroundMuted;
  return (
    <Section title={asking ? "答える" : "返事を送る"} icon="MessageSquareReply" theme={theme} trailing={<Shortcut action={ACTIONS.answer.id} />}>
      <Key action={ACTIONS.answer} run={() => field.current?.focus()} />
      <Key action={ACTIONS.send} run={send} />
      <TextInput
        ref={field}
        value={text}
        onChangeText={(next) => {
          setText(next);
          drafts.set(key, next);
        }}
        placeholder={asking ? "答えを書く" : "直してほしいことなどを書く"}
        placeholderTextColor={muted}
        accessibilityLabel={`ジョブ ${job.id} への返事`}
        multiline
        editable={!mutation.isPending}
        maxLength={LIMITS.answer}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          minHeight: 72,
          maxHeight: 220,
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: focused ? borderColor : theme.colors.border,
          backgroundColor: theme.colors.surface1,
          color: theme.colors.foreground,
          fontSize: base,
          lineHeight: base + 6,
          textAlignVertical: "top",
          outlineWidth: 0,
        }}
      />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ flex: 1, color: muted, fontSize: small, lineHeight: small + 6 }}>
          {`${title}に送ります。送ると、このジョブは作業中になります。`}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`ジョブ ${job.id} への返事を送る`}
          accessibilityState={{ disabled: !ready }}
          disabled={!ready}
          onPress={send}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 8,
            backgroundColor: theme.colors.accent,
            opacity: ready ? 1 : 0.5,
          }}
        >
          <Icon name={mutation.isPending ? "LoaderCircle" : "Send"} size={16} color={theme.colors.accentForeground} />
          <Text style={{ color: theme.colors.accentForeground, fontSize: base, fontWeight: "600" }}>
            {mutation.isPending ? "送信中" : "送信"}
          </Text>
          <KeysOnFill action={ACTIONS.send} theme={theme} />
        </Pressable>
      </View>
    </Section>
  );
}
