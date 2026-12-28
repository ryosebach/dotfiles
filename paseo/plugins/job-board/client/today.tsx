import { useWorkspace, type PluginScreenProps, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { memo, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { LIMITS, tickedByUser, waitsOnUser, type Job } from "../shared/board";
import { dayLabel } from "../shared/day";
import { boardOfWorkspace, mentionsReference } from "./board-data";
import { DayPicker, SmallButton } from "./day-picker";
import { shortTime } from "./format";
import { JobCard } from "./job-card";
import { useRepo, type Navigation } from "./links";
import { OpenedJob } from "./opened-job";
import { TODAY_STYLES, todayTone } from "./palette";
import { Reason } from "./reason";
import {
  minutesText,
  nextInQueue,
  orderLast,
  orderUp,
  perWorkspace,
  progressOf,
  reasonOf,
  refKey,
  workOf,
  type Progress,
  type Queue,
  type TodayEntry,
  type TodayLists,
  type TodaySection,
} from "./today-data";
import { usePlanMaker, usePlanMove, usePutOffAll, useTick, useTickAll, useTodayLists, type Ticked } from "./use-board";

type Theme = PluginScreenProps["theme"];

type Shared = {
  today: string;
  lists: TodayLists;
  workspaces: ReadonlyMap<string, WorkspaceRef>;
  theme: Theme;
  navigation: Navigation;
  onOpen: (workspaceId: string, id: number, answer: boolean) => void;
  /** Told the jobs the user ticked done, so that the page can offer to put them back. */
  onTicked: (ticked: readonly Ticked[]) => void;
};

/**
 * The day's list: every workspace's jobs that wait on the user, by what the day's plan says of them.
 * The day's goals stand at the top and what takes a few minutes under them; then what the plan
 * proposes to close or to put off, which one press each takes; then what has no place yet. What was
 * put off, and what was dealt with today, is folded at the foot. The AI makes a plan when asked, and
 * the user moves any job from its card. The page's button goes through the day's jobs one by one in
 * the detail view. The day is done when every job on it has an answer: done, replied to, or put off.
 */
export function TodayView({
  theme,
  compact,
  navigation,
  onOpen,
  onTicked,
}: Pick<Shared, "theme" | "navigation" | "onOpen" | "onTicked"> & { compact: boolean }) {
  const { today, lists, workspaces } = useTodayLists();
  const progress = useMemo(() => progressOf(lists), [lists]);
  const toast = useToast();
  const tickAll = useTickAll(onTicked);
  const putOffAll = usePutOffAll();
  const [queue, setQueue] = useState<Queue | null>(null);
  const latest = useRef(queue);
  latest.current = queue;
  const start = (jobs: readonly TodayEntry[]) =>
    setQueue(jobs.length > 0 ? { jobs: jobs.map(({ workspaceId, id }) => ({ workspaceId, id })), at: 0, skipped: 0 } : null);
  /** Goes on from the job at `at`. A reply that arrives once the user has gone on from there moves nothing. */
  const goOn = (at: number, skipped: boolean) => {
    const current = latest.current;
    if (!current || current.at !== at) return;
    const from = { ...current, skipped: current.skipped + (skipped ? 1 : 0) };
    const next = nextInQueue(from, lists);
    setQueue(next);
    if (next) return;
    if (from.skipped > 0) toast.show(`ひととおり見ました。${from.skipped} 件は、そのままにしています`);
    else toast.show("ひととおり片付きました。お疲れさまでした", { variant: "success" });
  };
  const work = workOf(lists);
  const shared: Shared = { today, lists, workspaces, theme, navigation, onOpen, onTicked };
  return (
    <>
      <Header theme={theme} today={today} progress={progress} onStart={work.length > 0 ? () => start(work) : undefined} />
      {progress.left > 0 ? (
        <Section
          {...shared}
          section="goal"
          hint={
            lists.goal.length === 0
              ? "まず、今日のゴールを 1〜3 個決めましょう。下のジョブの「ゴールへ」で、ここに上がります。"
              : lists.goal.length > LIMITS.goals
                ? `ゴールが ${lists.goal.length} 個あります。${LIMITS.goals} 個までに絞ると、1 日で届きやすくなります。`
                : undefined
          }
        />
      ) : null}
      <Section
        {...shared}
        section="quick"
        trailing={
          lists.goal.length > 0 && lists.quick.length > 1 ? (
            <SmallButton theme={theme} icon="Play" label="ここだけ続けて" onPress={() => start(lists.quick)} />
          ) : null
        }
      />
      <Section
        {...shared}
        section="close"
        hint="もう終わっていそうなものです。中身が合っていれば、完了にしてください。"
        trailing={
          lists.close.length > 1 ? (
            <SmallButton
              theme={theme}
              icon="CheckCheck"
              label="まとめて完了"
              accessibilityLabel={`完了にしてよさそうな ${lists.close.length} 件を、まとめて完了にする`}
              disabled={tickAll.pending}
              onPress={() => tickAll.run(perWorkspace(lists.close))}
            />
          ) : null
        }
      />
      <Section
        {...shared}
        section="later"
        hint="回すと、その日か、エージェントが動かすまで、待ちから外れます。"
        trailing={
          lists.later.length > 1 ? (
            <SmallButton
              theme={theme}
              icon="CalendarDays"
              label="まとめて回す"
              accessibilityLabel={`今日でなくてよさそうな ${lists.later.length} 件を、それぞれの日まで回す`}
              disabled={putOffAll.pending}
              onPress={() =>
                putOffAll.run(lists.later.flatMap(({ workspaceId, id, until }) => (until === null ? [] : [{ workspaceId, id, until }])))
              }
            />
          ) : null
        }
      />
      <Section {...shared} section="open" />
      {progress.left === 0 ? <Finished theme={theme} handled={progress.handled} /> : null}
      <Section {...shared} section="off" folds />
      <Section {...shared} section="handled" folds />
      {queue ? (
        <OpenedJob
          opened={{ ...queue.jobs[queue.at], answer: false }}
          theme={theme}
          compact={compact}
          navigation={navigation}
          onTicked={(ticked) => onTicked([ticked])}
          onClose={() => setQueue(null)}
          flow={{
            position: queue.at + 1,
            total: queue.jobs.length,
            last: nextInQueue(queue, lists) === null,
            onHandled: () => goOn(queue.at, false),
            onSkip: () => goOn(queue.at, true),
          }}
        />
      ) : null}
    </>
  );
}

/** The day, how far it has come, the button that goes through its jobs, and the AI's plan. */
function Header({ theme, today, progress, onStart }: { theme: Theme; today: string; progress: Progress; onStart?: () => void }) {
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  const large = theme.fontSize?.xl ?? 18;
  const muted = theme.colors.foregroundMuted;
  const total = progress.handled + progress.left;
  const time = progress.minutes > 0 ? `${progress.untimed > 0 ? "分かるだけで" : "およそ"} ${minutesText(progress.minutes)}` : null;
  return (
    <View style={{ gap: 12, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 8 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: large, fontWeight: "700" }}>{dayLabel(today, today)}</Text>
        <Text style={{ color: theme.colors.foreground, fontSize: base, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
          {`残り ${progress.left} 件`}
        </Text>
        {time ? <Text style={{ color: muted, fontSize: small }}>{time}</Text> : null}
        <Text style={{ color: muted, fontSize: small, fontVariant: ["tabular-nums"] }}>{`片付けた ${progress.handled} 件`}</Text>
        <View style={{ flexGrow: 1 }} />
        {onStart ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="今日のジョブを 1 件ずつ続けて片付ける"
            onPress={onStart}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 8,
              backgroundColor: theme.colors.accent,
            }}
          >
            <Icon name="Play" size={16} color={theme.colors.accentForeground} />
            <Text style={{ color: theme.colors.accentForeground, fontSize: base, fontWeight: "600" }}>続けて片付ける</Text>
          </Pressable>
        ) : null}
      </View>
      {total > 0 ? (
        <View
          accessibilityRole="progressbar"
          accessibilityLabel="今日の進み具合"
          accessibilityValue={{ min: 0, max: total, now: progress.handled }}
          style={{ height: 6, borderRadius: 999, overflow: "hidden", backgroundColor: theme.colors.border }}
        >
          <View style={{ height: 6, borderRadius: 999, width: `${(progress.handled / total) * 100}%`, backgroundColor: theme.colors.statusSuccess }} />
        </View>
      ) : null}
      {progress.left > 0 ? <PlanMaker theme={theme} /> : null}
    </View>
  );
}

/** Asks the AI for a plan of the day, with a word about the day if the user has one, and says how it goes. */
function PlanMaker({ theme }: { theme: Theme }) {
  const { status, make, starting } = usePlanMaker();
  const [note, setNote] = useState("");
  const [focused, setFocused] = useState(false);
  const small = theme.fontSize?.sm ?? 12;
  const muted = theme.colors.foregroundMuted;
  const running = starting || status?.state === "running";
  const made = status?.state === "done";
  const ask = () => {
    if (!running) make(note.trim());
  };
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <TextInput
          value={note}
          onChangeText={setNote}
          onSubmitEditing={ask}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          editable={!running}
          maxLength={LIMITS.dayNote}
          placeholder="AI へのひとこと（なくても大丈夫）例：午後は会議。リリースを先に"
          placeholderTextColor={muted}
          accessibilityLabel="今日の案を作る AI へのひとこと"
          style={{
            flexGrow: 1,
            flexShrink: 1,
            flexBasis: 240,
            minWidth: 0,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: focused ? theme.colors.accent : theme.colors.border,
            backgroundColor: theme.colors.surface0,
            color: theme.colors.foreground,
            fontSize: small,
            outlineWidth: 0,
          }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={made ? "AI に今日の案を作り直してもらう" : "AI に今日の案を作ってもらう"}
          accessibilityState={{ disabled: running, busy: running }}
          disabled={running}
          onPress={ask}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.accent,
            opacity: running ? 0.6 : 1,
          }}
        >
          {running ? <ActivityIndicator size={14} color={theme.colors.foreground} /> : <Icon name="Sparkles" size={14} color={theme.colors.foreground} />}
          <Text style={{ color: theme.colors.foreground, fontSize: small, fontWeight: "600" }}>
            {running ? "案を作っています" : made ? "案を作り直す" : "AI に案を作ってもらう"}
          </Text>
        </Pressable>
      </View>
      <Text
        accessibilityLiveRegion="polite"
        style={{ color: status?.state === "failed" && !running ? theme.colors.statusDanger : muted, fontSize: small, lineHeight: small + 6 }}
      >
        {running
          ? "待っているジョブを読んで、分けています。長いと 2 分ほどかかります。ほかの画面に移っても続きます。"
          : status?.state === "failed"
            ? `案を作れませんでした。${status.error ?? ""}`
            : made
              ? `${shortTime(status.at ?? "")} に、${status.planned} 件を分けました。作り直しても、あなたが動かしたジョブはそのままです。`
              : "待っているジョブを、ゴール、サクッと終わるもの、完了にしてよさそうなもの、今日でなくてよさそうなものに分けます。決めるのはあなたです。"}
      </Text>
    </View>
  );
}

/** What stands in place of the day's jobs once every one of them has an answer, or when there was none. */
function Finished({ theme, handled }: { theme: Theme; handled: number }) {
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ alignItems: "center", gap: 6, paddingVertical: 24 }}>
      <Icon name={handled > 0 ? "PartyPopper" : "CircleCheck"} size={28} color={theme.colors.statusSuccess} />
      <Text style={{ color: theme.colors.foreground, fontSize: base, fontWeight: "700", textAlign: "center" }}>
        {handled > 0 ? `今日の分は、これで空です。${handled} 件片付けました。` : "あなたを待っているジョブはありません。"}
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, textAlign: "center" }}>
        作業中のジョブが動いて、あなたの番になると、またここに出ます。
      </Text>
    </View>
  );
}

/** A section of the day's list. It is not drawn while it is empty, but for the goals, whose hint says what to do. */
function Section({
  section,
  hint,
  trailing,
  folds = false,
  ...shared
}: Shared & {
  section: TodaySection;
  hint?: string;
  trailing?: ReactNode;
  /** True for a section that is folded until the user opens it. */
  folds?: boolean;
}) {
  const { lists, theme } = shared;
  const entries = lists[section];
  const [unfolded, setUnfolded] = useState(false);
  const tone = useMemo(() => todayTone(section, theme.colors), [section, theme]);
  if (entries.length === 0 && section !== "goal") return null;
  const { label, icon } = TODAY_STYLES[section];
  const small = theme.fontSize?.sm ?? 12;
  const muted = theme.colors.foregroundMuted;
  const open = !folds || unfolded;
  const header = (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
      <Icon name={icon} size={16} color={tone.label} />
      <Text style={{ color: tone.label, fontWeight: "700", fontSize: small }}>{label}</Text>
      <Text style={{ flexGrow: 1, color: muted, fontSize: small, fontVariant: ["tabular-nums"] }}>{entries.length}</Text>
      {trailing}
      {folds ? <Icon name={open ? "ChevronDown" : "ChevronRight"} size={16} color={muted} /> : null}
    </View>
  );
  return (
    <View
      style={{
        gap: 8,
        paddingVertical: 10,
        paddingHorizontal: 8,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: tone.border,
        backgroundColor: tone.background,
      }}
    >
      {folds ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`「${label}」のジョブを${open ? "隠す" : "表示する"}`}
          onPress={() => setUnfolded((value) => !value)}
        >
          {header}
        </Pressable>
      ) : (
        header
      )}
      {hint && open ? <Text style={{ color: muted, fontSize: small, lineHeight: small + 6, paddingHorizontal: 4 }}>{hint}</Text> : null}
      {open
        ? entries.map((entry, index) => {
            const workspace = shared.workspaces.get(entry.workspaceId);
            if (!workspace) return null;
            const placed = section === "goal" || section === "quick";
            return (
              <TodayCard
                key={refKey(entry)}
                entry={entry}
                workspace={workspace}
                today={shared.today}
                lastGoal={orderLast(lists.goal)}
                lastQuick={orderLast(lists.quick)}
                up={placed ? orderUp(entries, index) : null}
                theme={theme}
                navigation={shared.navigation}
                onOpen={shared.onOpen}
                onTicked={shared.onTicked}
              />
            );
          })
        : null}
    </View>
  );
}

/** A job on the day's list, read from its own workspace's board, with the buttons that move it. */
const TodayCard = memo(function TodayCard({
  entry,
  workspace,
  today,
  lastGoal,
  lastQuick,
  up,
  theme,
  navigation,
  onOpen,
  onTicked,
}: Pick<Shared, "today" | "theme" | "navigation" | "onOpen" | "onTicked"> & {
  entry: TodayEntry;
  workspace: WorkspaceRef;
  /** The orders that put a job last among the goals and among the quick ones. */
  lastGoal: number;
  lastQuick: number;
  /** The order that moves the job one up in its section, or null when it cannot. */
  up: number | null;
}) {
  const job = useWorkspace(workspace, (snapshot) => boardOfWorkspace(snapshot).jobs.find((candidate) => candidate.id === entry.id) ?? null);
  const place = useWorkspace(workspace, (snapshot) => snapshot.title || snapshot.name);
  const repo = useRepo(entry.workspaceId, job ? mentionsReference([job]) : false);
  const tick = useTick(entry.workspaceId, (ticked) => onTicked([ticked]));
  const { move, pending } = usePlanMove(entry.workspaceId, entry.id);
  const [shown, setShown] = useState(false);
  const [picking, setPicking] = useState(false);
  if (!job) return null;
  const { section, until } = entry;
  const placed = section === "goal" || section === "quick";
  const busy = pending || tick.pending.includes(job.id);
  // A placed job keeps its buttons away until asked: the day's work reads better without them.
  const buttons = placed ? shown : section !== "handled";
  return (
    <JobCard
      job={job}
      theme={theme}
      repo={repo}
      navigation={navigation}
      pending={busy}
      onOpen={(id, answer) => onOpen(entry.workspaceId, id, answer)}
      onTick={waitsOnUser(job.state) ? () => tick.run([job.id]) : undefined}
      onUndo={tickedByUser(job) ? () => tick.undo([job.id]) : undefined}
      showState
      place={place ?? undefined}
      lead={<Lead job={job} entry={entry} today={today} theme={theme} />}
      corner={
        placed ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`ジョブ ${job.id} を動かすボタンを${shown ? "隠す" : "出す"}`}
            accessibilityState={{ expanded: shown }}
            onPress={() => {
              setShown((value) => !value);
              setPicking(false);
            }}
            hitSlop={8}
            style={{ paddingTop: 1 }}
          >
            <Icon name="Ellipsis" size={18} color={theme.colors.foregroundMuted} />
          </Pressable>
        ) : null
      }
      foot={
        buttons ? (
          <>
            {section === "off" ? (
              <SmallButton theme={theme} icon="Undo2" label="いま待ちに戻す" disabled={busy} onPress={() => move({ to: "now" })} />
            ) : null}
            {section === "close" ? (
              <SmallButton
                theme={theme}
                icon="CircleCheck"
                label="完了にする"
                accessibilityLabel={`ジョブ ${job.id} を、案のとおり完了にする`}
                strong
                disabled={busy}
                onPress={() => tick.run([job.id])}
              />
            ) : null}
            {section === "later" && until ? (
              <SmallButton
                theme={theme}
                icon="CalendarDays"
                label={`${dayLabel(until, today)}まで回す`}
                accessibilityLabel={`ジョブ ${job.id} を、案のとおり${dayLabel(until, today)}まで回す`}
                strong
                disabled={busy}
                onPress={() => move({ to: "later", until })}
              />
            ) : null}
            {section !== "goal" && section !== "off" ? (
              <SmallButton
                theme={theme}
                icon="Target"
                label="ゴールへ"
                accessibilityLabel={`ジョブ ${job.id} を今日のゴールにする`}
                disabled={busy}
                onPress={() => move({ to: "lane", lane: "goal", order: lastGoal })}
              />
            ) : null}
            {section !== "quick" && section !== "off" ? (
              <SmallButton
                theme={theme}
                icon="Zap"
                label="サクッとへ"
                accessibilityLabel={`ジョブ ${job.id} をサクッと終わるものに入れる`}
                disabled={busy}
                onPress={() => move({ to: "lane", lane: "quick", order: lastQuick })}
              />
            ) : null}
            <SmallButton
              theme={theme}
              icon="CalendarDays"
              label={section === "later" || section === "off" ? "別の日" : "あとで"}
              accessibilityLabel={`ジョブ ${job.id} をあとでにする日を選ぶ`}
              expanded={picking}
              disabled={busy}
              onPress={() => setPicking((value) => !value)}
            />
            {up !== null ? (
              <SmallButton
                theme={theme}
                icon="ArrowUp"
                label="上へ"
                accessibilityLabel={`ジョブ ${job.id} を 1 つ上へ動かす`}
                disabled={busy}
                onPress={() => move({ to: "lane", lane: section === "goal" ? "goal" : "quick", order: up })}
              />
            ) : null}
            {placed ? (
              <SmallButton
                theme={theme}
                icon="Inbox"
                label="今日から外す"
                accessibilityLabel={`ジョブ ${job.id} を、まだ分けていないものに戻す`}
                disabled={busy}
                onPress={() => move({ to: "out" })}
              />
            ) : null}
          </>
        ) : null
      }
      under={buttons && picking ? <DayPicker theme={theme} today={today} disabled={busy} onPick={(day) => move({ to: "later", until: day })} /> : null}
    />
  );
});

/**
 * The line under a job's title that says why it stands where it does: the reason the AI gave, how
 * long the job may take, and since when it has been on the list. A reason given before an agent
 * changed the job gives way to a word that it has moved on.
 */
function Lead({ job, entry, today, theme }: { job: Job; entry: TodayEntry; today: string; theme: Theme }) {
  const small = theme.fontSize?.sm ?? 12;
  const { section, minutes, days, carried } = entry;
  const placed = section === "goal" || section === "quick";
  const why = reasonOf(job, today);
  const tags: string[] = [];
  if (section !== "handled" && job.plan?.day === today && job.plan.moved) tags.push("エージェントが動かしました");
  if (carried) tags.push(`前の日の残り（${days} 日）`);
  if (placed && days > 1) tags.push(`${days} 日目`);
  if (placed && minutes !== null) tags.push(`${minutesText(minutes)}ほど`);
  if (!why && tags.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2 }}>
      {why ? <Reason text={why} theme={theme} /> : null}
      {tags.map((tag) => (
        <Text key={tag} style={{ color: theme.colors.foregroundMuted, fontSize: small, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
          {tag}
        </Text>
      ))}
    </View>
  );
}
