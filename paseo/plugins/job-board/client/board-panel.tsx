import { useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { JOB_STATES, tickJobsRpc, waitsOnUser, type Job, type JobState } from "../shared/board";
import { JobDetail } from "./job-detail";
import { LinkPills, NoteText, openableLinks, useRepo, type Navigation } from "./links";
import { STATE_STYLES, cardTone, stateTone, type CardTone, type Tone } from "./palette";
import { useBoard } from "./use-board";
import { watchHover } from "./web";

type Theme = PluginWorkspacePanelProps["theme"];
type Tick = { run: (ids: number[]) => void; pending: readonly number[] };

/** Order inside a section: by number for open jobs, most recently finished first for done jobs. */
function sortJobs(state: JobState, jobs: Job[]): Job[] {
  if (state === "done") return [...jobs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id);
  return [...jobs].sort((a, b) => a.id - b.id);
}

/** Marks jobs done through the daemon, which saves the board; the panel then updates from the metadata. */
function useTick(workspaceId: string): Tick {
  const tickJobs = useRpc(tickJobsRpc);
  const toast = useToast();
  const mutation = useMutation({
    mutationFn: (ids: number[]) => tickJobs({ workspaceId, ids }),
    onError: (error) => toast.error(error instanceof Error ? error.message : String(error)),
  });
  return { run: (ids) => mutation.mutate(ids), pending: mutation.isPending ? (mutation.variables ?? []) : [] };
}

/** True when some text on the board may hold a `#123`, which needs the workspace's repository. */
const mentionsReference = (jobs: readonly Job[]) => jobs.some((job) => /#\d/.test(job.note) || /#\d/.test(job.detail ?? ""));

/**
 * Explorer panel that draws the board from the workspace metadata, one section per state in
 * JOB_STATES order, with the done section folded at first. Pressing a job opens its detail view,
 * with the reply field focused when it was opened from the card's reply button. The writes made from
 * here, ticking jobs and checks and sending replies, go through the daemon.
 */
export function BoardPanel({ theme, layout, workspaceId, navigation }: PluginWorkspacePanelProps) {
  const board = useBoard(workspaceId);
  const tick = useTick(workspaceId);
  const [showDone, setShowDone] = useState(false);
  const [opened, setOpened] = useState<{ id: number; answer: boolean } | null>(null);
  const repo = useRepo(workspaceId, useMemo(() => mentionsReference(board.jobs), [board]));
  const groups = useMemo(
    () =>
      JOB_STATES.map((state) => ({ state, jobs: sortJobs(state, board.jobs.filter((job) => job.state === state)) })).filter(
        (group) => group.jobs.length > 0,
      ),
    [board],
  );
  const openJob = opened === null ? undefined : board.jobs.find((job) => job.id === opened.id);
  const padding = layout.compact ? 12 : 14;

  if (groups.length === 0) {
    return (
      <View style={{ flex: 1, padding, backgroundColor: theme.colors.surface0 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.base ?? 14, lineHeight: 20 }}>
          まだジョブはありません。会話の中で依頼や問題が出てくると、エージェントがここに追加します。
        </Text>
      </View>
    );
  }
  return (
    <>
      <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding, gap: 10 }}>
        {groups.map(({ state, jobs }) => (
          <Section
            key={state}
            state={state}
            jobs={jobs}
            theme={theme}
            tick={tick}
            repo={repo}
            navigation={navigation}
            onOpen={(id, answer) => setOpened({ id, answer })}
            open={state !== "done" || showDone}
            onToggle={state === "done" ? () => setShowDone((value) => !value) : undefined}
          />
        ))}
      </ScrollView>
      {openJob ? (
        <JobDetail
          job={openJob}
          onClose={() => setOpened(null)}
          focusAnswer={opened?.answer ?? false}
          workspaceId={workspaceId}
          repo={repo}
          theme={theme}
          navigation={navigation}
          onTick={waitsOnUser(openJob.state) ? () => tick.run([openJob.id]) : undefined}
        />
      ) : null}
    </>
  );
}

const Section = memo(function Section({
  state,
  jobs,
  theme,
  tick,
  repo,
  navigation,
  onOpen,
  open,
  onToggle,
}: {
  state: JobState;
  jobs: Job[];
  theme: Theme;
  tick: Tick;
  repo: string | null;
  navigation: Navigation;
  /** Opens the job's detail view; `answer` focuses its reply field. */
  onOpen: (id: number, answer: boolean) => void;
  open: boolean;
  onToggle?: () => void;
}) {
  const { label, icon } = STATE_STYLES[state];
  const tone = useMemo(() => stateTone(state, theme.colors), [state, theme]);
  const card = useMemo(() => cardTone(state, theme.colors), [state, theme]);
  const small = theme.fontSize?.sm ?? 12;
  const header = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
      <Icon name={icon} size={16} color={tone.label} />
      <Text style={{ color: tone.label, fontWeight: "700", fontSize: small }}>{label}</Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, flex: 1 }}>{jobs.length}</Text>
      {state === "to-check" && jobs.length > 1 ? (
        <TickAllButton ids={jobs.map((job) => job.id)} tick={tick} tone={tone} fontSize={small} />
      ) : null}
      {onToggle ? (
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={16} color={theme.colors.foregroundMuted} />
      ) : null}
    </View>
  );
  return (
    <View
      style={{
        backgroundColor: tone.background,
        borderWidth: 1,
        borderColor: tone.border,
        borderRadius: 10,
        paddingVertical: 10,
        paddingHorizontal: 8,
        gap: 8,
      }}
    >
      {onToggle ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`${label}のジョブを${open ? "隠す" : "表示する"}`}
          onPress={onToggle}
        >
          {header}
        </Pressable>
      ) : (
        header
      )}
      {open
        ? jobs.map((job) => (
            <Row
              key={job.id}
              job={job}
              tone={tone}
              card={card}
              theme={theme}
              done={state === "done"}
              repo={repo}
              navigation={navigation}
              pending={tick.pending.includes(job.id)}
              onOpen={onOpen}
              onTick={waitsOnUser(state) ? () => tick.run([job.id]) : undefined}
            />
          ))
        : null}
    </View>
  );
});

/** The button on a card that opens the job's detail view with its reply field ready to type in. */
function AnswerButton({ jobId, tone, fontSize, onPress }: { jobId: number; tone: Tone; fontSize: number; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`ジョブ ${jobId} に答える`}
      onPress={onPress}
      hitSlop={4}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: tone.border,
        backgroundColor: tone.background,
      }}
    >
      <Icon name="MessageSquareReply" size={12} color={tone.label} />
      <Text style={{ color: tone.label, fontSize, fontWeight: "600" }}>答える</Text>
    </Pressable>
  );
}

function TickAllButton({ ids, tick, tone, fontSize }: { ids: number[]; tick: Tick; tone: Tone; fontSize: number }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="確認待ちのジョブをすべて完了にする"
      onPress={() => tick.run(ids)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: tone.border,
      }}
    >
      <Icon name="CheckCheck" size={14} color={tone.label} />
      <Text style={{ color: tone.label, fontSize, fontWeight: "600" }}>すべて完了</Text>
    </Pressable>
  );
}

/**
 * A job's card: everything about the job sits inside it, its links and its tick too, and the reply
 * button of a job that waits on the user's decision. Pressing the card anywhere but on those
 * buttons, or on an address in its note, opens the detail view. The card lights up while the
 * pointer is over any part of it.
 */
const Row = memo(function Row({
  job,
  tone,
  card,
  theme,
  done,
  repo,
  navigation,
  pending,
  onOpen,
  onTick,
}: {
  job: Job;
  tone: Tone;
  card: CardTone;
  theme: Theme;
  done: boolean;
  repo: string | null;
  navigation: Navigation;
  pending: boolean;
  /** Opens the job's detail view; `answer` focuses its reply field. */
  onOpen: (id: number, answer: boolean) => void;
  onTick?: () => void;
}) {
  const box = useRef<View>(null);
  const [hovered, setHovered] = useState(false);
  // A Pressable's own hover ends as the pointer moves onto a button inside it, such as a link, so
  // the card watches the pointer itself.
  useEffect(
    () =>
      watchHover(
        box.current,
        () => setHovered(true),
        () => setHovered(false),
      ),
    [],
  );
  const links = useMemo(() => openableLinks(job.links, navigation), [job.links, navigation]);
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  const muted = theme.colors.foregroundMuted;
  const checks = job.checks ?? [];
  const ticked = checks.filter((check) => check.done).length;
  // A reply goes to the agent that last changed the job, so a job with no agent on record takes none.
  const canAnswer = job.state === "needs-you" && job.agent !== undefined;
  return (
    <Pressable
      ref={box}
      accessibilityRole="button"
      accessibilityLabel={`ジョブ ${job.id}「${job.title}」の詳細を開く`}
      onPress={() => onOpen(job.id, false)}
      style={({ pressed }) => ({
        gap: 8,
        paddingVertical: 8,
        paddingHorizontal: 10,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: hovered ? card.hoverBorder : card.border,
        backgroundColor: hovered || pressed ? card.hoverBackground : card.background,
        opacity: pending ? 0.5 : 1,
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <Text style={{ color: done ? muted : tone.label, fontWeight: "700", fontSize: base, minWidth: 28, fontVariant: ["tabular-nums"] }}>
          #{job.id}
        </Text>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ color: done ? muted : theme.colors.foreground, fontWeight: "600", fontSize: base }}>{job.title}</Text>
          {job.note !== "" ? <NoteText note={job.note} repo={repo} color={muted} linkColor={tone.label} fontSize={small} /> : null}
          {done && job.checkedByUser ? <Text style={{ color: muted, fontSize: small }}>あなたが確認済み</Text> : null}
          {checks.length > 0 || job.detail ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginTop: 2 }}>
              {checks.length > 0 ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                  <Icon name="ListChecks" size={12} color={muted} />
                  <Text style={{ color: muted, fontSize: small, fontVariant: ["tabular-nums"] }}>
                    {ticked}/{checks.length}
                  </Text>
                </View>
              ) : null}
              {job.detail ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                  <Icon name="FileText" size={12} color={muted} />
                  <Text style={{ color: muted, fontSize: small }}>説明</Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
        {onTick ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`ジョブ ${job.id} を完了にする`}
            disabled={pending}
            onPress={onTick}
            hitSlop={8}
            style={{ paddingTop: 1 }}
          >
            <Icon name="CircleCheck" size={18} color={muted} />
          </Pressable>
        ) : null}
      </View>
      {links.length > 0 || canAnswer ? (
        <View style={{ paddingLeft: 36 }}>
          <LinkPills
            links={links}
            navigation={navigation}
            theme={theme}
            borderColor={tone.border}
            before={canAnswer ? <AnswerButton jobId={job.id} tone={tone} fontSize={small} onPress={() => onOpen(job.id, true)} /> : null}
          />
        </View>
      ) : null}
    </Pressable>
  );
});
