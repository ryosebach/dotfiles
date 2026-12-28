import type { WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, View, type TextInput as NativeTextInput } from "react-native";
import { LIMITS, type Job } from "../shared/board";
import { dayLabel } from "../shared/day";
import { ACTIONS } from "./actions";
import type { Acts } from "./cursor";
import { SmallButton } from "./day-picker";
import { shortTime } from "./format";
import { JobCard } from "./job-card";
import { Key, KeysOnFill } from "./keys";
import { OpenedJob } from "./opened-job";
import { usePageCard, type CardShared } from "./page-card";
import { TODAY_STYLES, todayTone } from "./palette";
import { Reason } from "./reason";
import {
  minutesText,
  nextInQueue,
  orderDown,
  orderLast,
  orderUp,
  perWorkspace,
  previousInQueue,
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
import { usePlanMaker, usePutOffAll, useTickAll, useTodayLists, type Undo } from "./use-board";
import { CursorContext } from "./use-cursor";

type Theme = CardShared["theme"];

type Shared = CardShared & {
  lists: TodayLists;
  workspaces: ReadonlyMap<string, WorkspaceRef>;
};

/** The sections folded until the user opens them. */
const FOLDED: readonly TodaySection[] = ["off", "handled"];

/**
 * The day's list: every workspace's jobs that wait on the user, by what the day's plan says of them.
 * The day's goals stand at the top and what takes a few minutes under them; then what the plan
 * proposes to close or to put off, which one press each takes; then what has no place yet. What was
 * put off, and what was dealt with today, is folded at the foot. The AI makes a plan when asked, and
 * the user moves any job from its card. The page's button goes through the day's jobs one by one in
 * the detail view. The day is done when every job on it has an answer: done, replied to, or put off.
 */
export function TodayView({
  hostId,
  compact,
  undo,
  ...cards
}: CardShared & {
  hostId: string;
  compact: boolean;
  /** The ticks of the page, the last of which the detail view goes back to. */
  undo: Undo;
}) {
  const { theme, navigation, onTicked } = cards;
  const { today, lists, workspaces } = useTodayLists();
  const progress = useMemo(() => progressOf(lists), [lists]);
  const toast = useToast();
  const tickAll = useTickAll(onTicked);
  const putOffAll = usePutOffAll();
  const [unfolded, setUnfolded] = useState<readonly TodaySection[]>([]);
  const folded = FOLDED.filter((section) => lists[section].length > 0 && !unfolded.includes(section));
  const [queue, setQueue] = useState<Queue | null>(null);
  const latest = useRef(queue);
  latest.current = queue;
  // The page's cursor goes along, so that it is on the last job seen once the detail view closes.
  const cursor = useContext(CursorContext);
  const seen = queue?.jobs[queue.at];
  useEffect(() => {
    if (seen) cursor?.goTo(seen);
  }, [cursor, seen]);
  const start = (jobs: readonly TodayEntry[]) =>
    setQueue(jobs.length > 0 ? { jobs: jobs.map(({ workspaceId, id }) => ({ workspaceId, id })), at: 0, skipped: new Set() } : null);
  /** Goes on from the job at `at`. A reply that arrives once the user has gone on from there moves nothing. */
  const goOn = (at: number, skipped: boolean) => {
    const current = latest.current;
    if (!current || current.at !== at) return;
    const key = refKey(current.jobs[at]);
    const others = [...current.skipped].filter((each) => each !== key);
    const from = { ...current, skipped: new Set(skipped ? [...others, key] : others) };
    const next = nextInQueue(from, lists);
    setQueue(next);
    if (next) return;
    if (from.skipped.size > 0) toast.show(`ひととおり見ました。${from.skipped.size} 件は、そのままにしています`);
    else toast.show("ひととおり片付きました。お疲れさまでした", { variant: "success" });
  };
  const before = queue && previousInQueue(queue, lists);
  /** Where the last tick was made among the jobs gone through, or -1. */
  const undone = queue ? queue.jobs.findIndex((job) => undo.jobs.some((each) => refKey(each) === refKey(job))) : -1;
  const work = workOf(lists);
  const shared: Shared = { ...cards, lists, workspaces };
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
      {FOLDED.map((section) => (
        <Section
          key={section}
          {...shared}
          section={section}
          open={unfolded.includes(section)}
          onToggle={() => setUnfolded((shown) => (shown.includes(section) ? shown.filter((each) => each !== section) : [...shown, section]))}
        />
      ))}
      <Key action={ACTIONS.more} run={() => setUnfolded(folded.length > 0 ? FOLDED : [])} />
      {queue ? (
        <OpenedJob
          hostId={hostId}
          opened={{ ...queue.jobs[queue.at], answer: false }}
          theme={theme}
          compact={compact}
          navigation={navigation}
          onTicked={onTicked}
          onClose={() => setQueue(null)}
          flow={{
            position: queue.at + 1,
            total: queue.jobs.length,
            last: nextInQueue(queue, lists) === null,
            onHandled: () => goOn(queue.at, false),
            onSkip: () => goOn(queue.at, true),
            onBack: before ? () => setQueue(before) : undefined,
            onUndo:
              undone >= 0 && !undo.pending
                ? () => {
                    undo.undo();
                    setQueue({ ...queue, at: undone });
                  }
                : undefined,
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
            <KeysOnFill action={ACTIONS.flow} theme={theme} />
            <Key action={ACTIONS.flow} run={onStart} />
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
  const field = useRef<NativeTextInput>(null);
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
        <Key action={ACTIONS.ask} run={() => field.current?.focus()} />
        <TextInput
          ref={field}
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
  open = true,
  onToggle,
  lists,
  workspaces,
  ...cards
}: Shared & {
  section: TodaySection;
  hint?: string;
  trailing?: ReactNode;
  open?: boolean;
  /** Folds the section, or opens it; given for one that can be folded. */
  onToggle?: () => void;
}) {
  const { theme } = cards;
  const entries = lists[section];
  const tone = useMemo(() => todayTone(section, theme.colors), [section, theme]);
  if (entries.length === 0 && section !== "goal") return null;
  const { label, icon } = TODAY_STYLES[section];
  const small = theme.fontSize?.sm ?? 12;
  const muted = theme.colors.foregroundMuted;
  const header = (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
      <Icon name={icon} size={16} color={tone.label} />
      <Text style={{ color: tone.label, fontWeight: "700", fontSize: small }}>{label}</Text>
      <Text style={{ flexGrow: 1, color: muted, fontSize: small, fontVariant: ["tabular-nums"] }}>{entries.length}</Text>
      {trailing}
      {onToggle ? <Icon name={open ? "ChevronDown" : "ChevronRight"} size={16} color={muted} /> : null}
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
      {onToggle ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`「${label}」のジョブを${open ? "隠す" : "表示する"}`}
          onPress={onToggle}
        >
          {header}
        </Pressable>
      ) : (
        header
      )}
      {hint && open ? <Text style={{ color: muted, fontSize: small, lineHeight: small + 6, paddingHorizontal: 4 }}>{hint}</Text> : null}
      {open
        ? entries.map((entry, index) => {
            const workspace = workspaces.get(entry.workspaceId);
            if (!workspace) return null;
            const placed = section === "goal" || section === "quick";
            return (
              <TodayCard
                key={refKey(entry)}
                entry={entry}
                workspace={workspace}
                lastGoal={orderLast(lists.goal)}
                lastQuick={orderLast(lists.quick)}
                up={placed ? orderUp(entries, index) : null}
                down={placed ? orderDown(entries, index) : null}
                {...cards}
              />
            );
          })
        : null}
    </View>
  );
}

/** A job on the day's list, with the buttons that move it. */
const TodayCard = memo(function TodayCard({
  entry,
  workspace,
  lastGoal,
  lastQuick,
  up,
  down,
  ...cards
}: CardShared & {
  entry: TodayEntry;
  workspace: WorkspaceRef;
  /** The orders that put a job last among the goals and among the quick ones. */
  lastGoal: number;
  lastQuick: number;
  /** The orders that move the job one up and one down in its section, or null where it cannot go. */
  up: number | null;
  down: number | null;
}) {
  const { theme } = cards;
  const { section, until } = entry;
  const page = usePageCard({ ...cards, workspace, id: entry.id, group: section });
  const [shown, setShown] = useState(false);
  if (!page) return null;
  const { job, today, busy, move } = page;
  const lane = section === "goal" || section === "quick" ? section : null;
  const waits = section !== "off" && section !== "handled";
  // What moves the job, by its buttons and by the keys alike.
  const acts: Acts = {
    goal: waits && lane !== "goal" ? () => move({ to: "lane", lane: "goal", order: lastGoal }) : undefined,
    quick: waits && lane !== "quick" ? () => move({ to: "lane", lane: "quick", order: lastQuick }) : undefined,
    agree: section === "close" ? page.card.onTick : section === "later" && until ? () => move({ to: "later", until }) : undefined,
    out: lane ? () => move({ to: "out" }) : undefined,
    raise: lane && up !== null ? () => move({ to: "lane", lane, order: up }) : undefined,
    lower: lane && down !== null ? () => move({ to: "lane", lane, order: down }) : undefined,
  };
  // A placed job keeps its buttons away until asked: the day's work reads better without them.
  const buttons = lane ? shown : section !== "handled";
  return (
    <JobCard
      {...page.card}
      acts={busy ? undefined : { ...page.acts, ...acts }}
      showState
      place={page.place}
      lead={<Lead job={job} entry={entry} today={today} theme={theme} />}
      corner={
        lane ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`ジョブ ${job.id} を動かすボタンを${shown ? "隠す" : "出す"}`}
            accessibilityState={{ expanded: shown }}
            onPress={() => {
              setShown((value) => !value);
              page.closePicker();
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
            {section === "close" && acts.agree ? (
              <SmallButton
                theme={theme}
                icon="CircleCheck"
                label="完了にする"
                accessibilityLabel={`ジョブ ${job.id} を、案のとおり完了にする`}
                strong
                disabled={busy}
                onPress={acts.agree}
              />
            ) : null}
            {section === "later" && until && acts.agree ? (
              <SmallButton
                theme={theme}
                icon="CalendarDays"
                label={`${dayLabel(until, today)}まで回す`}
                accessibilityLabel={`ジョブ ${job.id} を、案のとおり${dayLabel(until, today)}まで回す`}
                strong
                disabled={busy}
                onPress={acts.agree}
              />
            ) : null}
            {acts.goal ? (
              <SmallButton
                theme={theme}
                icon="Target"
                label="ゴールへ"
                accessibilityLabel={`ジョブ ${job.id} を今日のゴールにする`}
                disabled={busy}
                onPress={acts.goal}
              />
            ) : null}
            {acts.quick ? (
              <SmallButton
                theme={theme}
                icon="Zap"
                label="サクッとへ"
                accessibilityLabel={`ジョブ ${job.id} をサクッと終わるものに入れる`}
                disabled={busy}
                onPress={acts.quick}
              />
            ) : null}
            <SmallButton
              theme={theme}
              icon="CalendarDays"
              label={section === "later" || section === "off" ? "別の日" : "あとで"}
              accessibilityLabel={`ジョブ ${job.id} をあとでにする日を選ぶ`}
              expanded={page.picking}
              disabled={busy}
              onPress={page.pick}
            />
            {acts.raise ? (
              <SmallButton
                theme={theme}
                icon="ArrowUp"
                label="上へ"
                accessibilityLabel={`ジョブ ${job.id} を 1 つ上へ動かす`}
                disabled={busy}
                onPress={acts.raise}
              />
            ) : null}
            {acts.lower ? (
              <SmallButton
                theme={theme}
                icon="ArrowDown"
                label="下へ"
                accessibilityLabel={`ジョブ ${job.id} を 1 つ下へ動かす`}
                disabled={busy}
                onPress={acts.lower}
              />
            ) : null}
            {acts.out ? (
              <SmallButton
                theme={theme}
                icon="Inbox"
                label="今日から外す"
                accessibilityLabel={`ジョブ ${job.id} を、まだ分けていないものに戻す`}
                disabled={busy}
                onPress={acts.out}
              />
            ) : null}
          </>
        ) : null
      }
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
