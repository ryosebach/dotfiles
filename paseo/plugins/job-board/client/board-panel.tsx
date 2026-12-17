import { useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { memo, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { JOB_STATES, tickJobsRpc, type Job, type JobState } from "../shared/board";
import { STATE_STYLES, stateTone, type Tone } from "./palette";
import { useBoard } from "./use-board";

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

/**
 * Explorer panel that draws the board from the workspace metadata, one section per state in
 * JOB_STATES order, with the done section folded at first. Ticking jobs done is the only write made
 * from here, and it goes through the daemon.
 */
export function BoardPanel({ theme, layout, workspaceId }: PluginWorkspacePanelProps) {
  const board = useBoard(workspaceId);
  const tick = useTick(workspaceId);
  const [showDone, setShowDone] = useState(false);
  const groups = useMemo(
    () =>
      JOB_STATES.map((state) => ({ state, jobs: sortJobs(state, board.jobs.filter((job) => job.state === state)) })).filter(
        (group) => group.jobs.length > 0,
      ),
    [board],
  );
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
    <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding, gap: 10 }}>
      {groups.map(({ state, jobs }) => (
        <Section
          key={state}
          state={state}
          jobs={jobs}
          theme={theme}
          tick={tick}
          open={state !== "done" || showDone}
          onToggle={state === "done" ? () => setShowDone((value) => !value) : undefined}
        />
      ))}
    </ScrollView>
  );
}

const Section = memo(function Section({
  state,
  jobs,
  theme,
  tick,
  open,
  onToggle,
}: {
  state: JobState;
  jobs: Job[];
  theme: Theme;
  tick: Tick;
  open: boolean;
  onToggle?: () => void;
}) {
  const { label, icon } = STATE_STYLES[state];
  const tone = useMemo(() => stateTone(state, theme.colors), [state, theme]);
  const small = theme.fontSize?.sm ?? 12;
  const tickable = state === "needs-you" || state === "to-check";
  const header = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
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
        paddingHorizontal: 12,
        gap: 10,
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
              theme={theme}
              done={state === "done"}
              pending={tick.pending.includes(job.id)}
              onTick={tickable ? () => tick.run([job.id]) : undefined}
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

const Row = memo(function Row({
  job,
  tone,
  theme,
  done,
  pending,
  onTick,
}: {
  job: Job;
  tone: Tone;
  theme: Theme;
  done: boolean;
  pending: boolean;
  onTick?: () => void;
}) {
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  const muted = theme.colors.foregroundMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, opacity: pending ? 0.5 : 1 }}>
      <Text style={{ color: done ? muted : tone.label, fontWeight: "700", fontSize: base, minWidth: 28, fontVariant: ["tabular-nums"] }}>
        #{job.id}
      </Text>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ color: done ? muted : theme.colors.foreground, fontWeight: "600", fontSize: base }}>{job.title}</Text>
        {job.note !== "" ? <Text style={{ color: muted, fontSize: small, lineHeight: small + 6 }}>{job.note}</Text> : null}
        {done && job.checkedByUser ? <Text style={{ color: muted, fontSize: small }}>あなたが確認済み</Text> : null}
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
  );
});
