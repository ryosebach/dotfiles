import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { JOB_STATES, shownState, tickedByUser, waitsOnUser, type Job, type JobState } from "../shared/board";
import { registerVoiceBoard } from "./door";
import { inFront } from "./web";
import { JobCard } from "./job-card";
import { JobDetail } from "./job-detail";
import { useRepo, type Navigation } from "./links";
import { STATE_STYLES, stateTone, type Tone } from "./palette";
import { mentionsReference } from "./board-data";
import { UndoBar } from "./undo-bar";
import { useBoard, useTick, useToday, useUndo, type Tick } from "./use-board";

type Theme = PluginWorkspacePanelProps["theme"];

/** Order inside a section: by number for open jobs, most recently finished first for done jobs. */
function sortJobs(state: JobState, jobs: Job[]): Job[] {
  if (state === "done") return [...jobs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id);
  return [...jobs].sort((a, b) => a.id - b.id);
}

/**
 * Explorer panel that draws the board from the workspace metadata, one section per state in
 * JOB_STATES order, with the done section folded at first; a job the user put off stands with those
 * set aside until its day. Pressing a job opens its detail view, with the reply field focused when it
 * was opened from the card's reply button. A job ticked done can be put back, from a bar under the
 * board for a while, and from its card and detail view later. The writes made from here, such as
 * ticking jobs and sending replies, go through the daemon.
 */
export function BoardPanel({ host, theme, layout, workspaceId, navigation }: PluginWorkspacePanelProps) {
  const board = useBoard(workspaceId);
  const today = useToday();
  const undo = useUndo();
  const tick = useTick(workspaceId, (ticked) => undo.add([ticked]));
  const [showDone, setShowDone] = useState(false);
  const [opened, setOpened] = useState<{ id: number; answer: boolean } | null>(null);
  const repo = useRepo(workspaceId, useMemo(() => mentionsReference(board.jobs), [board]));
  const groups = useMemo(
    () =>
      JOB_STATES.map((state) => ({ state, jobs: sortJobs(state, board.jobs.filter((job) => shownState(job, today) === state)) })).filter(
        (group) => group.jobs.length > 0,
      ),
    [board, today],
  );
  const openJob = opened === null ? undefined : board.jobs.find((job) => job.id === opened.id);
  const shown = groups.flatMap(({ state, jobs }) => (state !== "done" || showDone ? jobs : []));
  const padding = layout.compact ? 12 : 14;

  const root = useRef<View>(null);
  useLayoutEffect(() => {
    if (openJob) return;
    return registerVoiceBoard({
      hostId: host.id, workspaceId,
      open(target) {
        if (!inFront(root.current)) return null;
        if (target === "current") return "ジョブの番号を指定してください";
        const job = target === "first" ? shown[0] : board.jobs.find(job => job.id === target);
        if (!job) return "このボードに該当するジョブがありません";
        if (job.state === "done") setShowDone(true);
        setOpened({ id: job.id, answer: false });
        return `ジョブ ${job.id} へ`;
      },
    });
  });

  if (groups.length === 0) {
    return (
      <View ref={root} style={{ flex: 1, padding, backgroundColor: theme.colors.surface0 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.base ?? 14, lineHeight: 20 }}>
          まだジョブはありません。会話の中で依頼や問題が出てくると、エージェントがここに追加します。
        </Text>
      </View>
    );
  }
  return (
    <View ref={root} style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding, gap: 10 }}>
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
      <UndoBar undo={undo} theme={theme} padding={padding} />
      {openJob ? (
        <JobDetail
          hostId={host.id}
          job={openJob}
          onClose={() => setOpened(null)}
          focusAnswer={opened?.answer ?? false}
          compact={layout.compact}
          workspaceId={workspaceId}
          repo={repo}
          theme={theme}
          navigation={navigation}
          onTick={waitsOnUser(openJob.state) ? () => tick.run([openJob.id]) : undefined}
          onUndo={tickedByUser(openJob) ? () => tick.undo([openJob.id]) : undefined}
          onStep={(step) => {
            const at = shown.findIndex((job) => job.id === openJob.id);
            const next = at < 0 ? undefined : shown[at + step];
            if (next) setOpened({ id: next.id, answer: false });
            return !!next;
          }}
        />
      ) : null}
    </View>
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
            <JobCard
              key={job.id}
              job={job}
              theme={theme}
              repo={repo}
              navigation={navigation}
              pending={tick.pending.includes(job.id)}
              onOpen={onOpen}
              onTick={waitsOnUser(job.state) ? () => tick.run([job.id]) : undefined}
              onUndo={tickedByUser(job) ? () => tick.undo([job.id]) : undefined}
            />
          ))
        : null}
    </View>
  );
});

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
