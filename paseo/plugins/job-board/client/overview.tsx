import {
  useActionScope,
  useWorkspace,
  useWorkspaces,
  type PluginScreenParams,
  type PluginScreenProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, ProjectIcon, ScrollView } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { BOARD_KEY, JOB_STATES, type JobState } from "../shared/board";
import { ACTIONS, SCOPES } from "./actions";
import { registerVoiceBoard } from "./door";
import { editingText, inFront, voiceTitles } from "./web";
import {
  boardOf,
  boardOfWorkspace,
  byAttention,
  byState,
  countStates,
  listed,
  projectCounts,
  shownJobs,
  type Grouping,
  type OverviewFilter,
  type ProjectCount,
} from "./board-data";
import { KanbanBoard } from "./kanban";
import { OpenedJob, type Opened } from "./opened-job";
import { useOverviewPrefs, type OverviewPrefs } from "./overview-prefs";
import { PageCard, type CardShared } from "./page-card";
import { KeyBar, KeyList, PageKeys } from "./page-keys";
import { STATE_STYLES, stateTone } from "./palette";
import { TodayView } from "./today";
import { UndoBar } from "./undo-bar";
import { useJobEntries, useJobTotals, useToday, useUndo } from "./use-board";
import { CursorContext, usePageCursor } from "./use-cursor";

type Theme = PluginScreenProps["theme"];

export const OVERVIEW_SCREEN = "overview";

/**
 * The overview's params, as its address carries them: `filter`, "all" or the default "waiting", and
 * `parent`, the id of a workspace whose child workspaces alone are shown.
 */
function readParams(params: PluginScreenParams): { filter: OverviewFilter; parent: string | null } {
  return { filter: params.filter === "all" ? "all" : "waiting", parent: params.parent || null };
}

/** True when two flat records hold the same values, so that a selection that did not change keeps the view as it is. */
function sameFields<Value extends Record<string, unknown>>(left: Value | null, right: Value | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.is(left[key], right[key]));
}

/**
 * The jobs of every workspace on one page: as the day's list (`TodayView`), as a list, workspace by
 * workspace, or as a board, a column per state. The list shows the jobs that wait on the user, or
 * every open job; the board shows every open job, grouped in its columns by workspace or project,
 * and the latest done ones when asked. Both can be narrowed to one project and to the child
 * workspaces of one workspace; the day's list takes in everything. Pressing a job opens the same
 * detail view as on its board, and a job ticked done can be put back from a bar under the page for a
 * while. The keys do all of that as well, on the card with the cursor (`PageKeys`). Helpers'
 * workspaces and those being archived are left out; archived ones are not in the app's list. The
 * view, the board's grouping and its done column are kept on this device.
 */
export function OverviewScreen({ host, theme, layout, params, navigation }: PluginScreenProps) {
  const [prefs, setPrefs] = useOverviewPrefs();
  const [filter, setFilter] = useState<OverviewFilter>(() => readParams(params).filter);
  const [parent, setParent] = useState<string | null>(() => readParams(params).parent);
  const [project, setProject] = useState<string | null>(null);
  // Opened again with other params, the page follows them.
  useEffect(() => {
    const next = readParams(params);
    setFilter(next.filter);
    setParent(next.parent);
  }, [params.filter, params.parent]);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [listing, setListing] = useState(false);
  const undo = useUndo();
  const cursor = usePageCursor();
  const root = useRef<View>(null);
  const active = useActionScope(SCOPES.page) !== null;
  useLayoutEffect(() => {
    if (!active || !cursor || listing || opened) return;
    return registerVoiceBoard({
      hostId: host.id, workspaceId: null,
      titles: () => voiceTitles(root.current, cursor.current?.node()),
      open(target) {
        if (editingText() || !inFront(root.current)) return null;
        const card = cursor.pickJob(target);
        if (!card) return "一覧でジョブを一つ選んでください";
        if (target === "current" && !inFront(card.node())) return "選択中のジョブを表示してください";
        cursor.goTo(card);
        return cursor.run("open") ? `ジョブ ${card.id} へ` : null;
      },
    });
  }, [active, cursor, listing, opened, host.id]);
  const totals = useJobTotals();
  const today = useToday();
  // Opened for the child workspaces of one, the page shows the list: the day's list is not narrowed.
  const view = parent !== null && prefs.view === "today" ? "list" : prefs.view;
  const boardView = view === "board";
  useLayoutEffect(() => {
    if (cursor) cursor.columns = boardView && !layout.compact;
  }, [cursor, boardView, layout.compact]);
  const underParent = (workspace: { parentWorkspace: WorkspaceRef | null }) => parent === null || workspace.parentWorkspace?.id === parent;
  // The jobs of the workspaces narrowed to, before the project filter: the filter counts them, and
  // the board lays them out.
  const { entries, workspaces: refs } = useJobEntries((workspace) => listed(workspace) && underParent(workspace), boardView && prefs.showDone);
  const projects = useMemo(() => projectCounts(entries), [entries]);
  // A project whose open jobs are all gone drops out of the filter.
  const shownProject = project !== null && projects.some((count) => count.projectId === project) ? project : null;
  const inProject = (projectId: string | null | undefined) => shownProject === null || (projectId ?? "") === shownProject;
  const boardEntries = useMemo(() => entries.filter((entry) => inProject(entry.projectId)), [entries, shownProject]);
  const laneOrder = useMemo(
    () => (prefs.grouping === "project" ? projects.map((count) => count.projectId) : [...refs.keys()]),
    [prefs.grouping, projects, refs],
  );
  const workspaces = useWorkspaces({
    where: (workspace) =>
      listed(workspace) && underParent(workspace) && inProject(workspace.projectId) && shownJobs(boardOfWorkspace(workspace), filter, today).length > 0,
    orderBy: byAttention(today),
  });
  const onOpen = useCallback((workspaceId: string, id: number, answer: boolean) => setOpened({ workspaceId, id, answer }), []);
  const padding = layout.compact ? 12 : 20;
  const cards: CardShared = { theme, navigation, onOpen, onTicked: undo.add };
  const onView = (next: OverviewPrefs["view"]) => {
    cursor?.keepJob();
    if (next === "today") setParent(null);
    setPrefs({ view: next });
  };
  /** Puts back what was ticked last. The cursor goes to it, wherever it stands again. */
  const takeBack = () => {
    const [job] = undo.jobs;
    if (!job || undo.pending) return;
    undo.undo();
    cursor?.goTo(job);
  };
  const undoable = undo.jobs.length > 0;
  return (
    <CursorContext.Provider value={cursor}>
      <View ref={root} style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ padding, gap: 14, width: "100%", ...(boardView ? {} : { maxWidth: 960, alignSelf: "center" as const }) }}
        >
          <Toolbar
            theme={theme}
            totals={totals}
            view={view}
            onView={onView}
            prefs={prefs}
            onPrefs={setPrefs}
            filter={filter}
            onFilter={setFilter}
            projects={projects}
            project={shownProject}
            onProject={setProject}
            parent={parent}
            onClearParent={() => {
              setPrefs({ view });
              setParent(null);
            }}
          />
          {view === "today" ? (
            <TodayView {...cards} hostId={host.id} compact={layout.compact} undo={undo} />
          ) : boardView ? (
            <KanbanBoard
              entries={boardEntries}
              workspaces={refs}
              grouping={prefs.grouping}
              order={laneOrder}
              showDone={prefs.showDone}
              compact={layout.compact}
              {...cards}
            />
          ) : workspaces.length === 0 ? (
            <Empty
              theme={theme}
              filter={filter}
              narrowed={parent !== null || shownProject !== null}
              totals={totals}
              onShowAll={() => setFilter("all")}
            />
          ) : (
            workspaces.map((workspace) => (
              <WorkspaceSection
                key={workspace.key}
                workspace={workspace}
                filter={filter}
                onShowChildren={setParent}
                {...cards}
              />
            ))
          )}
        </ScrollView>
        <UndoBar undo={undo} onUndo={takeBack} theme={theme} padding={padding} shortcut={ACTIONS.undo} />
        {cursor ? (
          <PageKeys
            cursor={cursor}
            onView={onView}
            onMore={
              view === "board"
                ? () => setPrefs({ showDone: !prefs.showDone })
                : view === "list"
                  ? () => setFilter(filter === "all" ? "waiting" : "all")
                  : undefined
            }
            onUndo={undoable ? takeBack : undefined}
            onList={() => setListing(true)}
          />
        ) : null}
        {cursor && !layout.compact ? (
          <KeyBar cursor={cursor} theme={theme} padding={padding} view={view} undoable={undoable} onList={() => setListing(true)} />
        ) : null}
        {listing ? <KeyList theme={theme} compact={layout.compact} onClose={() => setListing(false)} /> : null}
        {opened ? (
          <OpenedJob
            hostId={host.id}
            opened={opened}
            theme={theme}
            compact={layout.compact}
            navigation={navigation}
            onTicked={undo.add}
            onClose={() => setOpened(null)}
            onStep={(step) => {
              const next = cursor?.moveFrom(opened, step);
              if (next) onOpen(next.workspaceId, next.id, false);
              return !!next;
            }}
          />
        ) : null}
      </View>
    </CursorContext.Provider>
  );
}

const openCount = (totals: Record<JobState, number>) => JOB_STATES.reduce((sum, state) => (state === "done" ? sum : sum + totals[state]), 0);

const GROUPINGS: { value: Grouping; label: string }[] = [
  { value: "workspace", label: "ワークスペース" },
  { value: "project", label: "プロジェクト" },
  { value: "none", label: "まとめない" },
];

/**
 * The page's controls: the day's list, the list or the board; and but for the day's list, which has
 * its own head, the list's filter, or the board's grouping and done column; the project filter; the
 * parent workspace narrowed to; and the totals of every workspace's open jobs.
 */
function Toolbar({
  theme,
  totals,
  view,
  onView,
  prefs,
  onPrefs,
  filter,
  onFilter,
  projects,
  project,
  onProject,
  parent,
  onClearParent,
}: {
  theme: Theme;
  totals: Record<JobState, number>;
  /** The view shown, which is not always the one kept in `prefs`. */
  view: OverviewPrefs["view"];
  onView: (view: OverviewPrefs["view"]) => void;
  prefs: OverviewPrefs;
  onPrefs: (patch: Partial<OverviewPrefs>) => void;
  filter: OverviewFilter;
  onFilter: (filter: OverviewFilter) => void;
  projects: readonly ProjectCount[];
  project: string | null;
  onProject: (project: string | null) => void;
  parent: string | null;
  onClearParent: () => void;
}) {
  const small = theme.fontSize?.sm ?? 12;
  const muted = theme.colors.foregroundMuted;
  const parentTitle = useWorkspace(parent ?? "", (workspace) => workspace.title || workspace.name);
  const summary = JOB_STATES.filter((state) => state !== "done" && totals[state] > 0);
  const boardView = view === "board";
  const views = (
    <>
      <FilterPill theme={theme} icon="Sun" label="今日" active={view === "today"} onPress={() => onView("today")} />
      <FilterPill theme={theme} icon="LayoutList" label="一覧" active={view === "list"} onPress={() => onView("list")} />
      <FilterPill theme={theme} icon="SquareKanban" label="看板" active={boardView} onPress={() => onView("board")} />
    </>
  );
  if (view === "today") return <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>{views}</View>;
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {views}
        <Divider theme={theme} />
        {boardView ? (
          <>
            <Text style={{ color: muted, fontSize: small }}>まとめ方</Text>
            {GROUPINGS.map((grouping) => (
              <FilterPill
                key={grouping.value}
                theme={theme}
                label={grouping.label}
                active={prefs.grouping === grouping.value}
                onPress={() => onPrefs({ grouping: grouping.value })}
              />
            ))}
            <FilterPill
              theme={theme}
              icon={prefs.showDone ? "SquareCheck" : "Square"}
              label="完了も出す"
              active={prefs.showDone}
              onPress={() => onPrefs({ showDone: !prefs.showDone })}
            />
          </>
        ) : (
          <>
            <FilterPill
              theme={theme}
              label={`待っているもの ${totals["needs-you"] + totals["to-check"]}`}
              active={filter === "waiting"}
              onPress={() => onFilter("waiting")}
            />
            <FilterPill theme={theme} label={`すべて ${openCount(totals)}`} active={filter === "all"} onPress={() => onFilter("all")} />
          </>
        )}
      </View>
      {projects.length > 1 || project !== null ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Text style={{ color: muted, fontSize: small }}>プロジェクト</Text>
          <FilterPill theme={theme} label="すべて" active={project === null} onPress={() => onProject(null)} />
          {projects.map((count) => (
            <FilterPill
              key={count.projectId}
              theme={theme}
              label={`${count.name || "プロジェクトなし"} ${count.count}`}
              active={project === count.projectId}
              onPress={() => onProject(project === count.projectId ? null : count.projectId)}
            />
          ))}
        </View>
      ) : null}
      {parent ? (
        <View style={{ flexDirection: "row" }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="子のワークスペースだけの表示をやめる"
            onPress={onClearParent}
            style={{
              flexShrink: 1,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
            }}
          >
            <Icon name="FolderTree" size={14} color={muted} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: small }}>
              {`${parentTitle ?? "アプリに見当たらないワークスペース"}の子だけ`}
            </Text>
            <Icon name="X" size={14} color={muted} />
          </Pressable>
        </View>
      ) : null}
      {summary.length > 0 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4 }}>
          <Text style={{ color: muted, fontSize: small }}>全体</Text>
          {summary.map((state) => (
            <StateCount key={state} state={state} count={totals[state]} theme={theme} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Divider({ theme }: { theme: Theme }) {
  return <View style={{ width: 1, height: 18, backgroundColor: theme.colors.border, marginHorizontal: 2 }} />;
}

function FilterPill({
  theme,
  label,
  active,
  onPress,
  icon,
}: {
  theme: Theme;
  label: string;
  active: boolean;
  onPress: () => void;
  icon?: string;
}) {
  const small = theme.fontSize?.sm ?? 12;
  const color = active ? theme.colors.accentForeground : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 12,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: active ? theme.colors.accent : theme.colors.border,
        backgroundColor: active ? theme.colors.accent : "transparent",
      }}
    >
      {icon ? <Icon name={icon} size={14} color={color} /> : null}
      <Text style={{ color, fontSize: small, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

/** A state's icon, label and count, in the state's color. */
function StateCount({ state, count, theme }: { state: JobState; count: number; theme: Theme }) {
  const tone = useMemo(() => stateTone(state, theme.colors), [state, theme]);
  const { label, icon } = STATE_STYLES[state];
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Icon name={icon} size={12} color={tone.label} />
      <Text style={{ color: tone.label, fontSize: small, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{`${label} ${count}`}</Text>
    </View>
  );
}

function Empty({
  theme,
  filter,
  narrowed,
  totals,
  onShowAll,
}: {
  theme: Theme;
  filter: OverviewFilter;
  /** True when the page is narrowed to a project or to child workspaces. */
  narrowed: boolean;
  totals: Record<JobState, number>;
  onShowAll: () => void;
}) {
  const base = theme.fontSize?.base ?? 14;
  const text = narrowed
    ? "絞り込んだ中に、ここに出すジョブはありません。"
    : filter === "waiting"
      ? "あなたを待っているジョブはありません。"
      : "未完了のジョブはありません。";
  return (
    <View style={{ gap: 10, paddingVertical: 8 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: base, lineHeight: base + 6 }}>{text}</Text>
      {filter === "waiting" && openCount(totals) > 0 ? (
        <View style={{ flexDirection: "row" }}>
          <FilterPill theme={theme} label="すべてのジョブを見る" active={false} onPress={onShowAll} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * One workspace's jobs on the overview: its title and project, what waits on the user, a button to
 * show its child workspaces alone when they have jobs to show, and one to go to it. A child
 * workspace names its parent.
 */
const WorkspaceSection = memo(function WorkspaceSection({
  workspace,
  filter,
  onShowChildren,
  ...cards
}: CardShared & {
  workspace: WorkspaceRef;
  filter: OverviewFilter;
  onShowChildren: (workspaceId: string) => void;
}) {
  const { theme, navigation } = cards;
  const info = useWorkspace(
    workspace,
    (snapshot) => ({
      title: snapshot.title || snapshot.name,
      project: snapshot.projectDisplayName,
      parentId: snapshot.parentWorkspace?.id ?? null,
      raw: snapshot.metadata[BOARD_KEY] ?? null,
    }),
    sameFields,
  );
  const projectRef = useWorkspace(workspace, (snapshot) => snapshot.project);
  const parentTitle = useWorkspace(info?.parentId ?? "", (snapshot) => snapshot.title || snapshot.name);
  const today = useToday();
  const children = useWorkspaces({
    where: (snapshot) =>
      listed(snapshot) && snapshot.parentWorkspace?.id === workspace.id && shownJobs(boardOfWorkspace(snapshot), filter, today).length > 0,
  });
  const board = useMemo(() => boardOf(info?.raw ?? null), [info?.raw]);
  const jobs = useMemo(() => byState(shownJobs(board, filter, today), today), [board, filter, today]);
  const counts = useMemo(() => countStates(jobs, today), [jobs, today]);
  if (!info || jobs.length === 0) return null;
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  const muted = theme.colors.foregroundMuted;
  return (
    <View style={{ gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border }}>
      <View style={{ gap: 4 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 6 }}>
          {projectRef ? <ProjectIcon project={projectRef} size={16} displayName={info.project ?? undefined} /> : null}
          <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: base, fontWeight: "700" }}>
            {info.title}
          </Text>
          <Text numberOfLines={1} style={{ flexShrink: 1, color: muted, fontSize: small }}>
            {info.project}
          </Text>
          <View style={{ flexGrow: 1 }} />
          {(["needs-you", "to-check"] as const).map((state) =>
            counts[state] > 0 ? <StateCount key={state} state={state} count={counts[state]} theme={theme} /> : null,
          )}
          {children.length > 0 ? (
            <HeaderButton
              theme={theme}
              icon="FolderTree"
              label={`子 ${children.length}`}
              accessibilityLabel={`${info.title}の子のワークスペースだけを見る`}
              onPress={() => onShowChildren(workspace.id)}
            />
          ) : null}
          {navigation ? (
            <HeaderButton
              theme={theme}
              icon="ArrowUpRight"
              label="開く"
              accessibilityLabel={`${info.title}を開く`}
              onPress={() => navigation.openWorkspace({ workspaceId: workspace.id })}
            />
          ) : null}
        </View>
        {parentTitle ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Icon name="CornerDownRight" size={12} color={muted} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: muted, fontSize: small }}>{`親：${parentTitle}`}</Text>
          </View>
        ) : null}
      </View>
      {jobs.map((job) => (
        <PageCard key={job.id} workspace={workspace} id={job.id} group={workspace.id} showState {...cards} />
      ))}
    </View>
  );
});

function HeaderButton({
  theme,
  icon,
  label,
  accessibilityLabel,
  onPress,
}: {
  theme: Theme;
  icon: string;
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const small = theme.fontSize?.sm ?? 12;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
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
      <Icon name={icon} size={14} color={theme.colors.foreground} />
      <Text style={{ color: theme.colors.foreground, fontSize: small, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}
