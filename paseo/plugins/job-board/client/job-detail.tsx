import { useAgent, useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, Modal, ProviderIcon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { checkItemRpc, type AgentRecord, type Check, type HistoryEntry, type Job } from "../shared/board";
import { AGENT_STATUS_LABELS, shortTime } from "./format";
import { LinkRows, NoteText, openableLinks, type Navigation } from "./links";
import { STATE_STYLES, stateTone } from "./palette";
import { cleanDetail } from "./safe-text";

type Theme = PluginWorkspacePanelProps["theme"];

/**
 * The detail view of a job, opened from its card: the note, the detail as Markdown, the checklist
 * the user ticks, the links, the agent in charge, and the latest state changes.
 */
export function JobDetail({
  job,
  onClose,
  workspaceId,
  repo,
  theme,
  navigation,
  onTick,
}: {
  job: Job;
  onClose: () => void;
  workspaceId: string;
  repo: string | null;
  theme: Theme;
  navigation: Navigation;
  /** Marks the job done; given only while it waits on the user. */
  onTick?: () => void;
}) {
  const tone = useMemo(() => stateTone(job.state, theme.colors), [job.state, theme]);
  const { label, icon } = STATE_STYLES[job.state];
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  const muted = theme.colors.foregroundMuted;
  const detail = useMemo(() => (job.detail ? cleanDetail(job.detail, repo) : ""), [job.detail, repo]);
  const links = useMemo(() => openableLinks(job.links, navigation), [job.links, navigation]);
  return (
    <Modal
      title={`#${job.id} ${job.title}`}
      icon={<Icon name={icon} size={18} color={tone.label} />}
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Modal.Content>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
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
            <LinkRows links={links} navigation={navigation} theme={theme} />
          </Section>
        ) : null}
        <Section title="担当" icon="Bot" theme={theme}>
          {job.agent ? <AgentLine record={job.agent} theme={theme} /> : <Text style={{ color: muted, fontSize: small }}>記録がありません</Text>}
        </Section>
        {job.history?.length ? (
          <Section title="変化" icon="History" theme={theme}>
            {[...job.history].reverse().map((entry, index) => (
              <HistoryLine key={index} entry={entry} owner={job.agent} theme={theme} />
            ))}
          </Section>
        ) : null}
        {onTick ? (
          <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`ジョブ ${job.id} を完了にする`}
              onPress={() => {
                onTick();
                onClose();
              }}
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
              <Icon name="CircleCheck" size={16} color={tone.label} />
              <Text style={{ color: tone.label, fontSize: base, fontWeight: "600" }}>完了にする</Text>
            </Pressable>
          </View>
        ) : null}
      </Modal.Content>
    </Modal>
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
      toast.error(error instanceof Error ? error.message : String(error));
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

function AgentLine({ record, theme }: { record: AgentRecord; theme: Theme }) {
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
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>
        {status ? (AGENT_STATUS_LABELS[status] ?? status) : "アプリに見当たりません"}
      </Text>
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
        {who}
      </Text>
    </View>
  );
}
