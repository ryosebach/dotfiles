import { useAgent, useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, Modal, ProviderIcon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Platform,
  Pressable,
  Text,
  View,
  type NativeSyntheticEvent,
  type TextInput as NativeTextInput,
  type TextInputKeyPressEventData,
} from "react-native";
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
import { DayPicker, SmallButton } from "./day-picker";
import { AGENT_STATUS_LABELS, errorText, shortTime } from "./format";
import { LinkRows, NoteText, openableLinks, type Navigation } from "./links";
import { STATE_STYLES, stateTone, type Tone } from "./palette";
import { Reason } from "./reason";
import { cleanDetail } from "./safe-text";
import { reasonOf } from "./today-data";
import { usePlanMove, useToday } from "./use-board";
import { widenDialog } from "./web";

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
};

/**
 * The detail view of a job, opened from its card: the AI's reason for its place in the day's plan,
 * the note, the detail as Markdown, the checklist the user ticks, the links, a field to reply to the
 * agent while the job waits on the user, the agent in charge with a button to open its chat, the
 * latest state changes, and buttons that put the job off and mark it done, or take that back. With
 * `flow`, the view goes on to the next job once this one is dealt with, instead of closing.
 */
export function JobDetail({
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
  flow,
}: {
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
  // Any view inside the dialog finds it; the first row is at hand. Paseo may draw the content a
  // moment after the view opens, so the dialog is widened when the row is drawn, not on mount.
  const restoreWidth = useRef<() => void>(() => {});
  const first = useCallback(
    (node: View | null) => {
      restoreWidth.current();
      restoreWidth.current = node && !compact ? widenDialog(node, WIDE_DIALOG) : () => {};
    },
    [compact],
  );
  return (
    <Modal
      title={`#${job.id} ${job.title}`}
      icon={<Icon name={icon} size={18} color={tone.label} />}
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Modal.Content key={`${workspaceId}:${job.id}`}>
        <View ref={first} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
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
            <Text style={{ color: tone.label, fontSize: small, fontWeight: "600" }}>{label}</Text>
          </View>
          <Text style={{ color: muted, fontSize: small }}>{shortTime(job.updatedAt)} に更新</Text>
          {job.state === "done" && job.checkedByUser ? <Text style={{ color: muted, fontSize: small }}>あなたが確認済み</Text> : null}
        </View>
        {reason ? <Reason text={reason} theme={theme} /> : null}
        {job.note !== "" ? (
          <NoteText note={job.note} repo={repo} color={theme.colors.foreground} linkColor={tone.label} fontSize={base} />
        ) : null}
        {detail !== "" ? (
          <Section title="説明" icon="FileText" theme={theme}>
            <Markdown>{detail}</Markdown>
          </Section>
        ) : null}
        {job.checks?.length ? (
          <Checklist job={job} checks={job.checks} workspaceId={workspaceId} theme={theme} />
        ) : null}
        {links.length > 0 ? (
          <Section title="リンク" icon="Link" theme={theme}>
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
              tone={tone}
              fontSize={base}
              onPress={() => {
                onUndo();
                onClose();
              }}
            />
          ) : null}
        </View>
      </Modal.Content>
    </Modal>
  );
}

/** Puts a job off until a day, or, for one already put off, says until when and takes it back. */
function PutOff({ job, workspaceId, theme, onHandled }: { job: Job; workspaceId: string; theme: Theme; onHandled: () => void }) {
  const today = useToday();
  const { move, pending } = usePlanMove(workspaceId, job.id);
  const base = theme.fontSize?.base ?? 14;
  if (putOff(job, today) && job.later) {
    return (
      <Section title="あとで" icon="CalendarDays" theme={theme}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: base }}>{`${dayLabel(job.later, today)}まで、待ちから外しています。`}</Text>
          <SmallButton theme={theme} label="いま待ちに戻す" disabled={pending} onPress={() => move({ to: "now" })} />
        </View>
      </Section>
    );
  }
  return (
    <Section title="あとでにする（その日か、エージェントが動かすまで待ちから外れます）" icon="CalendarDays" theme={theme}>
      <DayPicker
        theme={theme}
        today={today}
        disabled={pending}
        onPick={(until) => {
          move({ to: "later", until });
          onHandled();
        }}
      />
    </Section>
  );
}

/** A button at the foot of the detail view. */
function FootButton({
  icon,
  label,
  accessibilityLabel,
  tone,
  fontSize,
  onPress,
}: {
  icon: string;
  label: string;
  accessibilityLabel: string;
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
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  return (
    <Section
      title="確かめること"
      icon="ListChecks"
      theme={theme}
      trailing={
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, fontVariant: ["tabular-nums"] }}>
          {shown.filter(Boolean).length}/{checks.length}
        </Text>
      }
    >
      {checks.map((item, index) => {
        const done = shown[index];
        return (
          <Pressable
            key={checkKey(index, item.text)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: done }}
            accessibilityLabel={item.text}
            onPress={() => {
              setWanted((current) => new Map(current).set(checkKey(index, item.text), !done));
              mutation.mutate({ index, text: item.text, done: !done });
            }}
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

/** Cmd+Enter (Ctrl+Enter off a Mac) in a text field, not while a Japanese input conversion is open. */
function isCmdEnter(event: NativeSyntheticEvent<TextInputKeyPressEventData>): boolean {
  const key = event.nativeEvent as TextInputKeyPressEventData & {
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    isComposing?: boolean;
    keyCode?: number;
  };
  return key.key === "Enter" && key.metaKey !== key.ctrlKey && !key.altKey && !key.shiftKey && !key.isComposing && key.keyCode !== 229;
}

/**
 * A field to reply to the agent in charge while the job waits on the user: the answer to its
 * question, or what to change in a result to check. The daemon sends the reply to the agent, after
 * its running turn if there is one, and moves the job back to running. Sent, the view closes; on a
 * failure, the text stays for another try.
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
  const [text, setText] = useState("");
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
    <Section title={asking ? "答える" : "返事を送る"} icon="MessageSquareReply" theme={theme}>
      <TextInput
        ref={field}
        value={text}
        onChangeText={setText}
        placeholder={asking ? "答えを書く" : "直してほしいことなどを書く"}
        placeholderTextColor={muted}
        accessibilityLabel={`ジョブ ${job.id} への返事`}
        multiline
        editable={!mutation.isPending}
        maxLength={LIMITS.answer}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyPress={(event) => {
          if (!isCmdEnter(event)) return;
          event.preventDefault();
          send();
        }}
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
          {`${title}に送ります。送ると、このジョブは作業中になります。${Platform.OS === "web" ? "⌘Enter でも送れます。" : ""}`}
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
        </Pressable>
      </View>
    </Section>
  );
}
