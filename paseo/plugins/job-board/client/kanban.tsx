import { useWorkspace, type PluginScreenProps, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, ProjectIcon, ScrollView } from "@getpaseo/plugin/client/ui";
import { memo, useMemo } from "react";
import { Text, View } from "react-native";
import { tickedByUser, waitsOnUser, type JobState } from "../shared/board";
import { boardColumns, boardOfWorkspace, mentionsReference, type Column, type Grouping, type JobEntry } from "./board-data";
import { JobCard } from "./job-card";
import { useRepo, type Navigation } from "./links";
import { STATE_STYLES, stateTone } from "./palette";
import { useTick, type Ticked } from "./use-board";

type Theme = PluginScreenProps["theme"];

/** The board's columns, in the order of the panel's sections. */
const OPEN_STATES: readonly JobState[] = ["needs-you", "to-check", "running", "parked"];

/** Done jobs shown in the done column, the latest ones. */
const DONE_LIMIT = 20;

/**
 * Every workspace's jobs on one board, a column per state: what waits on the user's decision, what
 * waits on the user's look, what is being worked on, what is set aside, and with `showDone`, the
 * latest done jobs. A column groups its jobs by workspace or project, or not at all; a card names
 * its workspace unless its lane does. Side by side on a wide window, with a sideways scroll when
 * they do not fit; one under another on a narrow one.
 */
export function KanbanBoard({
  entries,
  workspaces,
  grouping,
  order,
  showDone,
  compact,
  theme,
  navigation,
  onOpen,
  onTicked,
}: {
  entries: readonly JobEntry[];
  workspaces: ReadonlyMap<string, WorkspaceRef>;
  grouping: Grouping;
  /** The order lanes go in: workspace ids or project ids, as `grouping` says. */
  order: readonly string[];
  showDone: boolean;
  compact: boolean;
  theme: Theme;
  navigation: Navigation;
  onOpen: (workspaceId: string, id: number, answer: boolean) => void;
  /** Told the jobs the user ticked done on the board. */
  onTicked: (ticked: Ticked) => void;
}) {
  const columns = useMemo(
    () => boardColumns(entries, showDone ? [...OPEN_STATES, "done"] : OPEN_STATES, grouping, order, DONE_LIMIT),
    [entries, showDone, grouping, order],
  );
  const drawn = columns.map((column) => (
    <ColumnView
      key={column.state}
      column={column}
      workspaces={workspaces}
      grouping={grouping}
      theme={theme}
      navigation={navigation}
      onOpen={onOpen}
      onTicked={onTicked}
      style={compact ? undefined : { flex: 1, minWidth: 260, maxWidth: 440 }}
    />
  ));
  if (compact) return <View style={{ gap: 12 }}>{drawn}</View>;
  return (
    <ScrollView horizontal contentContainerStyle={{ flexGrow: 1, gap: 12, alignItems: "flex-start" }}>
      {drawn}
    </ScrollView>
  );
}

const ColumnView = memo(function ColumnView({
  column,
  workspaces,
  grouping,
  theme,
  navigation,
  onOpen,
  onTicked,
  style,
}: {
  column: Column;
  workspaces: ReadonlyMap<string, WorkspaceRef>;
  grouping: Grouping;
  theme: Theme;
  navigation: Navigation;
  onOpen: (workspaceId: string, id: number, answer: boolean) => void;
  onTicked: (ticked: Ticked) => void;
  style?: { flex: number; minWidth: number; maxWidth: number };
}) {
  const tone = useMemo(() => stateTone(column.state, theme.colors), [column.state, theme]);
  const { label, icon } = STATE_STYLES[column.state];
  const small = theme.fontSize?.sm ?? 12;
  const muted = theme.colors.foregroundMuted;
  return (
    <View
      style={[
        {
          gap: 8,
          paddingVertical: 10,
          paddingHorizontal: 8,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: tone.border,
          backgroundColor: tone.background,
        },
        style,
      ]}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
        <Icon name={icon} size={16} color={tone.label} />
        <Text style={{ color: tone.label, fontWeight: "700", fontSize: small }}>{label}</Text>
        <Text style={{ color: muted, fontSize: small, fontVariant: ["tabular-nums"] }}>{column.count}</Text>
      </View>
      {column.count === 0 ? <Text style={{ color: muted, fontSize: small, paddingHorizontal: 4 }}>なし</Text> : null}
      {column.lanes.map((lane) => (
        <View key={lane.key} style={{ gap: 6 }}>
          {grouping === "workspace" ? <WorkspaceLaneTitle workspace={workspaces.get(lane.key)} theme={theme} /> : null}
          {grouping === "project" ? <ProjectLaneTitle name={lane.entries[0]?.projectName ?? ""} theme={theme} /> : null}
          {lane.entries.map((entry) => {
            const workspace = workspaces.get(entry.workspaceId);
            return workspace ? (
              <KanbanCard
                key={`${entry.workspaceId}:${entry.id}`}
                entry={entry}
                workspace={workspace}
                showPlace={grouping !== "workspace"}
                theme={theme}
                navigation={navigation}
                onOpen={onOpen}
                onTicked={onTicked}
              />
            ) : null;
          })}
        </View>
      ))}
      {column.hidden > 0 ? (
        <Text style={{ color: muted, fontSize: small, paddingHorizontal: 4 }}>{`ほかに古い ${column.hidden} 件`}</Text>
      ) : null}
    </View>
  );
});

function WorkspaceLaneTitle({ workspace, theme }: { workspace: WorkspaceRef | undefined; theme: Theme }) {
  const title = useWorkspace(workspace ?? "", (snapshot) => snapshot.title || snapshot.name);
  const project = useWorkspace(workspace ?? "", (snapshot) => snapshot.project);
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4, marginTop: 2 }}>
      {project ? <ProjectIcon project={project} size={14} /> : <Icon name="FolderGit2" size={14} color={theme.colors.foregroundMuted} />}
      <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: small, fontWeight: "600" }}>
        {title ?? "アプリに見当たらないワークスペース"}
      </Text>
    </View>
  );
}

function ProjectLaneTitle({ name, theme }: { name: string; theme: Theme }) {
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4, marginTop: 2 }}>
      <Icon name="Folder" size={14} color={theme.colors.foregroundMuted} />
      <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: small, fontWeight: "600" }}>
        {name || "プロジェクトなし"}
      </Text>
    </View>
  );
}

/** A job on the board, read from its own workspace's board; it ticks done, goes back and opens there too. */
const KanbanCard = memo(function KanbanCard({
  entry,
  workspace,
  showPlace,
  theme,
  navigation,
  onOpen,
  onTicked,
}: {
  entry: JobEntry;
  workspace: WorkspaceRef;
  showPlace: boolean;
  theme: Theme;
  navigation: Navigation;
  onOpen: (workspaceId: string, id: number, answer: boolean) => void;
  onTicked: (ticked: Ticked) => void;
}) {
  const job = useWorkspace(workspace, (snapshot) => boardOfWorkspace(snapshot).jobs.find((candidate) => candidate.id === entry.id) ?? null);
  const place = useWorkspace(workspace, (snapshot) => snapshot.title || snapshot.name);
  const repo = useRepo(entry.workspaceId, job ? mentionsReference([job]) : false);
  const tick = useTick(entry.workspaceId, onTicked);
  if (!job) return null;
  return (
    <JobCard
      job={job}
      theme={theme}
      repo={repo}
      navigation={navigation}
      pending={tick.pending.includes(job.id)}
      onOpen={(id, answer) => onOpen(entry.workspaceId, id, answer)}
      onTick={waitsOnUser(job.state) ? () => tick.run([job.id]) : undefined}
      onUndo={tickedByUser(job) ? () => tick.undo([job.id]) : undefined}
      place={showPlace ? (place ?? undefined) : undefined}
    />
  );
});
