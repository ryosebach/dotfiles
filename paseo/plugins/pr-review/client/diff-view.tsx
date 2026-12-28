import type { VoiceGuide } from "./door";
import { commentTag } from "./voice-notes";
import { FlatList, Icon, Loading, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View, useWindowDimensions, type ViewStyle, type ViewToken } from "react-native";
import type { PrDetail, PrFile, PrRef, Thread } from "../shared/contracts";
import { prName } from "../shared/hosts";
import { JUMP_STEP_MS, afterJumpMove, jumpMove, startJump, type JumpLook } from "../shared/jump";
import { commentTarget, parsePatch, type DiffRow, type HunkRow } from "./diff";
import { EXPAND_STEP, expandGap, splitLines, withExpansions, type Expansion } from "./expand";
import { grammarFor, highlightRows, type Token } from "./highlight";
import { Composer, QuoteButton, ResolveButton, ThreadReply } from "./composer";
import { appendToDraft, draftLines, draftRevision, dropDraft, editDraft, newCommentDraft, replyDraft } from "./drafts";
import { SuggestionCard, markHandled, type PlacedSuggestion } from "./prereview";
import { ViewedToggle } from "./file-list";
import { discussedFiles, isHeldBack } from "./filter";
import { GENERATED_BADGE, fileStatus, timeAgo } from "./labels";
import { isDarkBackground, MONOSPACE, diffColors, focusRingColor, selectionColors, syntaxColors } from "./palette";
import { Avatar, Badge, Button, Message, errorText, openOnGitHub, type Theme } from "./parts";
import { MarkdownBody } from "./markdown-body";
import { useFilePatch, useFileText, type ReviewActions } from "./queries";
import { quoteOf } from "./quote";
import { isSingleLine, parseRangeKey, rangeBetween, rangeKey, rowsOfRange, type CommentRange } from "./selection";
import { lineKey, pendingCount, placeThreads } from "./threads";
import { suggestedLinesOf } from "./suggestion";
import { voiceRowPlace, clearTextSelection, onNextPointerRelease, onUserMove, placeInView, pointerUi, scrollViewBy } from "./web";
import { useKeyScroll, type ScrollControl } from "./scroll";

/** Space before thread cards, so they line up with the code rather than the line numbers. */
const GUTTER = 104;

/** CSS user-select for the web. React Native's View style type does not list it, but the web view applies it. */
const NO_SELECT = { userSelect: "none" } as unknown as ViewStyle;

type ThreadState = {
  actions: ReviewActions;
  editingId: string | null;
  setEditingId: (id: string | null) => void;
  /** The diff's rows, for what a suggested change in a comment would replace. */
  rows: readonly DiffRow[];
  /** The user has comments waiting in a pending review, so a reply can only go there. */
  pendingReview: boolean;
};

type Drag = { anchor: number; current: number };

function withKey(keys: ReadonlySet<string>, key: string, present: boolean): Set<string> {
  const next = new Set(keys);
  if (present) next.add(key);
  else next.delete(key);
  return next;
}

function sideName(side: string): string {
  return side === "LEFT" ? "変更前の" : "変更後の";
}

/** "12〜15 行目" for a range on one side, with the side named when the range crosses sides. */
/**
 * Asks the pre-review agent; null where the pull request has no clone to run an agent in.
 * `startsWith` names the model a question starts an agent with, when there is none yet.
 */
export type AskAgent = { send: (text: string) => Promise<unknown>; busy: boolean; startsWith: string | null } | null;

/** The question as the agent receives it: where, the lines themselves, then what the user asks. */
function questionAbout(path: string, range: CommentRange, rows: readonly DiffRow[], text: string): string {
  const span = rowsOfRange(rows, range);
  const lines = span
    ? rows.slice(span.from, span.to + 1).flatMap((row) =>
        row.kind === "add" ? [`+${row.text}`] : row.kind === "del" ? [`-${row.text}`] : row.kind === "context" || row.kind === "expanded" ? [` ${row.text}`] : [],
      )
    : [];
  return [`${path} の${rangeLabel(range)}について質問です。`, "", "```diff", ...lines, "```", "", text.trim()].join("\n");
}

function rangeLabel(range: CommentRange): string {
  if (isSingleLine(range)) return `${sideName(range.end.side)} ${range.end.line} 行目`;
  if (range.start.side === range.end.side) return `${sideName(range.end.side)} ${range.start.line}〜${range.end.line} 行目`;
  return `${sideName(range.start.side)} ${range.start.line} 行目から${sideName(range.end.side)} ${range.end.line} 行目`;
}

/**
 * What the rows of one file need for comments: the threads on its lines, the open comment boxes,
 * and the lines selected by a drag. Each file keeps its own, in both views.
 */
function useFileComments(prRef: PrRef, file: PrFile, rows: DiffRow[], threads: Thread[], actions: ReviewActions) {
  const lineKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const row of rows) {
      const target = commentTarget(row);
      if (target) keys.add(lineKey(target.side, target.line));
    }
    return keys;
  }, [rows]);
  const placed = useMemo(() => placeThreads(threads, file.path, lineKeys), [threads, file.path, lineKeys]);

  // Ranges with a comment being written, by range key. A draft kept from before reopens its box.
  const [composers, setComposers] = useState<Set<string>>(() => new Set(draftLines(prRef, file.path)));
  const openComposer = useCallback((key: string, open: boolean) => setComposers((keys) => withKey(keys, key, open)), []);
  const composersByEnd = useMemo(() => {
    const byEnd = new Map<string, { key: string; range: CommentRange }[]>();
    for (const key of composers) {
      const range = parseRangeKey(key);
      if (!range) continue;
      const end = lineKey(range.end.side, range.end.line);
      byEnd.set(end, [...(byEnd.get(end) ?? []), { key, range }]);
    }
    return byEnd;
  }, [composers]);
  const [editingId, setEditingId] = useState<string | null>(null);

  // A drag from the "+" of one line to another selects the lines between them, as on GitHub.
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const cancelRelease = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelRelease.current?.(), []);
  const startDrag = useCallback(
    (index: number) => {
      setDrag({ anchor: index, current: index });
      cancelRelease.current?.();
      cancelRelease.current = onNextPointerRelease(() => {
        cancelRelease.current = null;
        const finished = dragRef.current;
        setDrag(null);
        clearTextSelection();
        if (!finished) return;
        const picked = rangeBetween(rowsRef.current, finished.anchor, finished.current);
        if (picked) openComposer(rangeKey(picked.range), true);
      });
    },
    [openComposer],
  );
  const dragOver = useCallback((index: number) => {
    setDrag((value) => (value && value.current !== index ? { ...value, current: index } : value));
  }, []);

  const highlighted = useMemo(() => {
    const marked = new Set<number>();
    const mark = (from: number, to: number) => {
      for (let index = from; index <= to; index += 1) marked.add(index);
    };
    if (drag) {
      const picked = rangeBetween(rows, drag.anchor, drag.current);
      if (picked) mark(picked.from, picked.to);
    }
    for (const key of composers) {
      const range = parseRangeKey(key);
      const span = range ? rowsOfRange(rows, range) : null;
      if (span) mark(span.from, span.to);
    }
    return marked;
  }, [rows, drag, composers]);

  const pendingReview = useMemo(() => pendingCount(threads) > 0, [threads]);
  const threadState: ThreadState = { actions, editingId, setEditingId, rows, pendingReview };
  return { placed, composersByEnd, highlighted, dragging: drag !== null, editingId, threadState, openComposer, startDrag, dragOver };
}

type FileComments = ReturnType<typeof useFileComments>;

/**
 * A key that stays with a row when lines are expanded above it, so an open comment box is not
 * mounted again. Line numbers name a row; a note has no number and keeps its position.
 */
function rowKey(row: DiffRow, index: number): string {
  switch (row.kind) {
    case "hunk":
      return `h${row.oldStart}:${row.newStart}`;
    case "context":
      return `c${row.oldLine}:${row.newLine}`;
    case "expanded":
      return `e${row.oldLine}:${row.newLine}`;
    case "add":
      return `a${row.newLine}`;
    case "del":
      return `d${row.oldLine}`;
    case "expander":
      return `x${row.gap}`;
    default:
      return `n${index}`;
  }
}

/** Rows drawn at once per file in the all-files view before a file asks to be opened by hand. */
const LARGE_DIFF_ROWS = 400;

/** One diff row with the threads and comment boxes under it. */
function RowItem({
  guided,
  theme,
  prRef,
  file,
  row,
  index,
  comments,
  expansion,
  tokens,
  suggestions,
  ask,
  actions,
}: {
  theme: Theme;
  prRef: PrRef;
  file: PrFile;
  guided?: "start" | "rest";
  row: DiffRow;
  index: number;
  comments: FileComments;
  expansion: FileExpansion;
  tokens: Token[] | null;
  /** The pre-review's suggestions of this file, by the line they end on. */
  suggestions: ReadonlyMap<string, PlacedSuggestion[]>;
  ask: AskAgent;
  actions: ReviewActions;
}) {
  if (row.kind === "expander") {
    // Right above a hunk, the expander is drawn in that hunk's bar.
    if (expansion.display[index + 1]?.kind === "hunk") return null;
    return <HunkBar theme={theme} index={index} hunk={null} expander={row} expansion={expansion} onPointerOver={comments.dragOver} />;
  }
  if (row.kind === "hunk") {
    const above = expansion.display[index - 1];
    // Once the lines right above are shown, the code runs on and the header has nothing to say.
    if (above?.kind === "expanded") return null;
    return (
      <HunkBar
        theme={theme}
        index={index}
        hunk={row}
        expander={above?.kind === "expander" ? above : null}
        expansion={expansion}
        onPointerOver={comments.dragOver}
      />
    );
  }
  const target = commentTarget(row);
  const key = target ? lineKey(target.side, target.line) : null;
  return (
    <View testID={`pr-row:${index}`}>
      <DiffLine
        theme={theme}
        row={row}
        index={index}
        tokens={tokens}
        guided={guided}
        highlighted={comments.highlighted.has(index)}
        dragging={comments.dragging}
        onGutterPress={key ? () => comments.openComposer(key, true) : undefined}
        onPlusDown={key ? comments.startDrag : undefined}
        onPointerOver={comments.dragOver}
      />
      {key
        ? (comments.placed.byLine.get(key) ?? []).map((thread) => (
            <ThreadCard key={thread.id} theme={theme} thread={thread} state={comments.threadState} indent={GUTTER} />
          ))
        : null}
      {key
        ? (suggestions.get(key) ?? []).map(({ id, suggestion }) => (
            <SuggestionCard
              key={id}
              theme={theme}
              suggestion={suggestion}
              indent={GUTTER}
              onAdopt={() => {
                // The draft keeps whatever the user had already written for these lines.
                const start = { side: suggestion.side, line: suggestion.startLine ?? suggestion.line };
                const composerKey = rangeKey({ start, end: { side: suggestion.side, line: suggestion.line } });
                appendToDraft(newCommentDraft(prRef, file.path, composerKey), suggestion.body);
                comments.openComposer(composerKey, true);
                markHandled(id);
              }}
              onDismiss={() => markHandled(id)}
            />
          ))
        : null}
      {key
        ? (comments.composersByEnd.get(key) ?? []).map(({ key: composerKey, range }) => (
            <Composer
              // A box that is already open is drawn again when a suggestion adds to its draft.
              key={`${composerKey}#${draftRevision(newCommentDraft(prRef, file.path, composerKey))}`}
              theme={theme}
              indent={GUTTER}
              title={isSingleLine(range) ? undefined : `${rangeLabel(range)}へのコメント`}
              draftKey={newCommentDraft(prRef, file.path, composerKey)}
              submitLabel="コメントを追加"
              busy={actions.addComment.isPending}
              onAsk={ask ? (text) => ask.send(questionAbout(file.path, range, expansion.display, text)) : undefined}
              askLabel={ask?.startsWith ? `エージェントに聞く（${ask.startsWith} を起動）` : "エージェントに聞く"}
              asking={ask?.busy ?? false}
              suggestion={suggestedLinesOf(expansion.display, range)}
              onClose={() => comments.openComposer(composerKey, false)}
              onSubmit={(text) =>
                actions.addComment
                  .mutateAsync({
                    path: file.path,
                    line: range.end.line,
                    side: range.end.side,
                    ...(isSingleLine(range) ? {} : { startLine: range.start.line, startSide: range.start.side }),
                    body: text,
                  })
                  .then(() => {
                    dropDraft(newCommentDraft(prRef, file.path, composerKey));
                    comments.openComposer(composerKey, false);
                  })
              }
            />
          ))
        : null}
    </View>
  );
}

/** The bar above a file's diff: how it changed, its path, Viewed, and a link to GitHub. */
function FileHeader({
  theme,
  file,
  onToggleViewed,
  onBack,
  collapsed,
  onToggleCollapsed,
}: {
  theme: Theme;
  file: PrFile;
  onToggleViewed: (file: PrFile) => void;
  onBack?: () => void;
  /** Set in the all-files view, where each file folds. */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
}) {
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ padding: 10, gap: 6, backgroundColor: theme.colors.surface1 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {onBack ? <Button theme={theme} icon="ChevronLeft" label="ファイル一覧" onPress={onBack} /> : null}
        {onToggleCollapsed ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: !collapsed }}
            accessibilityLabel={collapsed ? `${file.path} を開く` : `${file.path} を畳む`}
            onPress={onToggleCollapsed}
            hitSlop={6}
          >
            <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} size={16} color={theme.colors.foregroundMuted} />
          </Pressable>
        ) : null}
        <Badge theme={theme} spec={fileStatus(file.status)} />
        {file.generated ? <Badge theme={theme} spec={GENERATED_BADGE} /> : null}
        <Text
          selectable
          style={{ flex: 1, minWidth: 120, color: theme.colors.foreground, fontFamily: MONOSPACE, fontSize: theme.fontSize?.code ?? 13 }}
        >
          {file.path}
        </Text>
        <Text style={{ fontSize: small }}>
          <Text style={{ color: theme.colors.statusSuccess }}>{`+${file.additions}`}</Text>
          {" "}
          <Text style={{ color: theme.colors.statusDanger }}>{`−${file.deletions}`}</Text>
        </Text>
        <ViewedToggle theme={theme} file={file} onToggle={onToggleViewed} withLabel />
        <Button theme={theme} icon="ExternalLink" label="GitHub" onPress={() => openOnGitHub(file.githubUrl)} />
      </View>
      {file.previousPath ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, fontFamily: MONOSPACE }}>{`${file.previousPath} から変更`}</Text>
      ) : null}
    </View>
  );
}

function CommentHelp({ theme }: { theme: Theme }) {
  return (
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>
      {pointerUi
        ? "行にカーソルを合わせると出る + を押すと、その行にコメントできます。+ から上下にドラッグすると、複数行にコメントできます。"
        : "行番号を押すと、その行にコメントできます。"}
      コメントは送信するまで自分にしか見えません。
    </Text>
  );
}

/** A message in place of a diff: no diff from GitHub, the head moved, still loading, or an error. */
function patchMessage(
  theme: Theme,
  file: PrFile,
  patch: { isPending: boolean; isError: boolean; error: unknown },
  stale: boolean,
) {
  if (!file.hasPatch) {
    return <Message theme={theme} icon="FileX" text="このファイルは差分が大きすぎるか、バイナリのため表示できません。GitHub で確認してください。" />;
  }
  if (stale) return <Message theme={theme} icon="RefreshCw" text="PR が更新されたので、読み込み直しています。" />;
  if (patch.isPending) return <Loading />;
  if (patch.isError) return <Message theme={theme} text={`差分を取得できませんでした。${errorText(patch.error)}`} />;
  return null;
}

/**
 * Unchanged lines around the hunks, shown on request as GitHub's "expand" does. The whole new file
 * is loaded on the first press; added and removed files are diff from top to bottom already.
 */
function useExpansion(prRef: PrRef, pr: PrDetail, file: PrFile, rows: DiffRow[]) {
  const canExpand = file.hasPatch && file.status !== "added" && file.status !== "removed";
  // Kept outside the component, so a file scrolled far away in the all-files view keeps its lines.
  const storeKey = `${prName(prRef)}@${pr.headSha}:${file.path}`;
  const [expansions, setExpansionsState] = useState<Map<number, Expansion>>(() => savedExpansions.get(storeKey) ?? new Map());
  const setExpansions = (update: (current: Map<number, Expansion>) => Map<number, Expansion>) =>
    setExpansionsState((current) => {
      const next = update(current);
      savedExpansions.set(storeKey, next);
      return next;
    });
  const [wanted, setWanted] = useState(() => (savedExpansions.get(storeKey)?.size ?? 0) > 0);
  const text = useFileText(prRef, pr.headSha, file.path, canExpand && wanted);
  const lines = useMemo(() => (text.data?.text != null ? splitLines(text.data.text) : null), [text.data]);
  const display = useMemo(() => (canExpand ? withExpansions(rows, expansions, lines) : rows), [canExpand, rows, expansions, lines]);
  const expand = useCallback((gap: number, how: "up" | "down" | "all") => {
    setWanted(true);
    setExpansions((current) => new Map(current).set(gap, expandGap(current.get(gap), how)));
  }, []);
  let problem: string | null = null;
  if (text.isError) problem = `前後の行を取得できませんでした。${errorText(text.error)}`;
  else if (text.data?.tooLarge) problem = "ファイルが大きすぎるため、前後の行は表示できません。";
  else if (text.data && text.data.text === null) problem = "このファイルの前後の行は表示できません。";
  return { display, expand, loading: wanted && text.isFetching, problem };
}

type FileExpansion = ReturnType<typeof useExpansion>;

/** Expanded lines per pull request, head commit and file, while the app runs. */
const savedExpansions = new Map<string, Map<number, Expansion>>();

/** The bar in a gap of hidden lines, with the buttons that show more of them. */
type ExpanderRowData = Extract<DiffRow, { kind: "expander" }>;

/**
 * The bar above a hunk, and where unchanged lines are hidden. As on GitHub, the buttons that show
 * hidden lines are small icons in the line number columns, and pointing at one says what it does
 * where the hunk header is. An expander right above a hunk shares that hunk's bar.
 */
function HunkBar({
  theme,
  index,
  hunk,
  expander,
  expansion,
  onPointerOver,
}: {
  theme: Theme;
  index: number;
  hunk: HunkRow | null;
  expander: ExpanderRowData | null;
  expansion: FileExpansion;
  onPointerOver: (index: number) => void;
}) {
  const colors = useMemo(() => diffColors(theme.colors), [theme]);
  const [hint, setHint] = useState<string | null>(null);
  const font = theme.fontSize?.code ?? 12;
  const lineHeight = Math.round(font * 1.5);
  const buttons: { how: "up" | "down" | "all"; icon: string; label: string }[] = [];
  if (expander && !expansion.problem) {
    const few = expander.hidden !== null && expander.hidden <= EXPAND_STEP;
    if (expander.up && !few) buttons.push({ how: "up", icon: "ChevronUp", label: `上に ${EXPAND_STEP} 行を表示` });
    if (expander.down && !few) buttons.push({ how: "down", icon: "ChevronDown", label: `下に ${EXPAND_STEP} 行を表示` });
    buttons.push({
      how: "all",
      icon: "ChevronsUpDown",
      label: expander.hidden === null ? "ファイルの終わりまで表示" : `省略された ${expander.hidden} 行をすべて表示`,
    });
  }
  let text = "";
  if (hint !== null) text = hint;
  else if (expander && expansion.loading) text = "読み込み中";
  else if (expander && expansion.problem) text = expansion.problem;
  else if (hunk) text = hunk.text;
  else if (expander && expander.hidden !== null) text = `${expander.hidden} 行を省略`;
  return (
    <View
      {...(pointerUi ? { onPointerEnter: () => onPointerOver(index) } : {})}
      style={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: lineHeight + 4,
        borderLeftWidth: 3,
        borderLeftColor: "transparent",
        backgroundColor: colors.hunkBackground,
      }}
    >
      {/* As wide as the two line number columns, so the text lines up with the code */}
      <View style={[NO_SELECT, { width: 88, flexDirection: "row", justifyContent: "center", gap: 2 }]}>
        {buttons.map((button) => (
          <ExpandButton
            key={button.how}
            theme={theme}
            icon={button.icon}
            label={button.label}
            height={lineHeight + 2}
            onHover={(on) => setHint(on ? button.label : null)}
            onPress={() => {
              setHint(null);
              if (expander) expansion.expand(expander.gap, button.how);
            }}
          />
        ))}
      </View>
      <Text
        selectable
        numberOfLines={1}
        style={{
          fontFamily: MONOSPACE,
          fontSize: font,
          lineHeight,
          flex: 1,
          paddingLeft: 16,
          paddingRight: 8,
          color: hint !== null ? theme.colors.foreground : theme.colors.foregroundMuted,
        }}
      >
        {text}
      </Text>
    </View>
  );
}

/** A small icon button in a hunk bar, with nothing drawn around it until it is pointed at. */
function ExpandButton({
  theme,
  icon,
  label,
  height,
  onPress,
  onHover,
}: {
  theme: Theme;
  icon: string;
  label: string;
  height: number;
  onPress: () => void;
  onHover: (on: boolean) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const hover = (on: boolean) => {
    setHovered(on);
    onHover(on);
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      onHoverIn={() => hover(true)}
      onHoverOut={() => hover(false)}
      style={({ pressed }) => ({
        width: 26,
        height,
        borderRadius: 4,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: hovered || pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <Icon name={icon} size={14} color={hovered ? theme.colors.foreground : theme.colors.foregroundMuted} />
    </Pressable>
  );
}

/** One file at a time. The rows scroll in a virtualized list, so long files stay fast. */
export function DiffPane({
  theme,
  prRef,
  pr,
  file,
  threads,
  actions,
  onToggleViewed,
  onClose,
  onStale,
  suggestions,
  ask,
  scrollRef,
  jump,
}: {
  theme: Theme;
  prRef: PrRef;
  pr: PrDetail;
  file: PrFile;
  threads: Thread[];
  actions: ReviewActions;
  onToggleViewed: (file: PrFile) => void;
  onClose?: () => void;
  onStale: () => void;
  suggestions: readonly PlacedSuggestion[];
  ask: AskAgent;
  /** Where the screen's arrow keys find this file's list, to scroll it without leaving the file. */
  jump?: Jump;
  scrollRef?: { current: ScrollControl | null };
}) {
  const keyScroll = useKeyScroll<DiffRow>(scrollRef);
  const windowHeight = useWindowDimensions().height;
  const patch = useFilePatch(prRef, pr.headSha, file.path, file.hasPatch);
  const rows = useMemo(() => (patch.data?.patch ? parsePatch(patch.data.patch) : []), [patch.data]);
  const stale = patch.data?.stale === true;
  useEffect(() => {
    if (stale) onStale();
  }, [stale, onStale]);
  const expansion = useExpansion(prRef, pr, file, rows);
  const comments = useFileComments(prRef, file, expansion.display, threads, actions);
  const tokens = useMemo(() => highlightRows(expansion.display, grammarFor(file.path)), [expansion.display, file.path]);
  const fileSuggestions = useMemo(() => suggestionsByLine(suggestions, file.path), [suggestions, file.path]);

  const toast = useToast();
  const list = keyScroll.listRef;
  const display = expansion.display;
  const openComposer = comments.openComposer;
  useEffect(() => {
    if (jump?.draftKey) openComposer(jump.draftKey, true);
  }, [jump, openComposer]);
  const target = jump?.voice && jump.line ? display.findIndex(row => voiceLine(row, jump) === jump.line) : 0;
  const notify = useRef(toast);
  notify.current = toast;
  useEffect(() => {
    if (!jump?.voice || jump.guide?.signal.aborted || !patch.data || stale || !display.length) return;
    if (target < 0) {
      notify.current.show("指定の行は表示中の差分にありません");
      return;
    }
    const scroller = list.current?.getScrollableNode();
    const find = () => list.current?.scrollToIndex({ index: target, viewPosition: 0.38, animated: false });
    if (!pointerUi || !jump.line) { find(); return; }
    // A successful scrollToIndex only means an estimate was requested.
    // Recheck the painted row after each batch, including variable-height threads.
    let state = startJump(Date.now());
    let timer: ReturnType<typeof setInterval>;
    const cancel = () => {
      clearInterval(timer);
      removeListener();
      jump.guide?.signal.removeEventListener("abort", cancel);
    };
    const removeListener = onUserMove(scroller, cancel);
    const step = () => {
      const box = voiceRowPlace(scroller, target);
      const look: JumpLook = {
        now: Date.now(), listed: !jump.guide?.signal.aborted, loadingAbove: false,
        target: box && { top: box.top - box.height * 0.35 },
        lastAbove: null, firstBelow: null,
      };
      const move = jumpMove(state, look);
      let moved = 0;
      if (move.kind === "find") find();
      if (move.kind === "place" && move.by) moved = scrollViewBy(scroller, move.by) ?? 0;
      const next = afterJumpMove(state, move, moved, look);
      state = next.state;
      if (!next.done) return;
      cancel();
      if (!box || box.top < -1 || box.top >= box.height) notify.current.show("指定の行まで移動できませんでした");
    };
    jump.guide?.signal.addEventListener("abort", cancel, { once: true });
    timer = setInterval(step, JUMP_STEP_MS);
    step();
    return cancel;
  }, [jump, target, display.length, list, patch.data, stale]);

  const message = patchMessage(theme, file, patch, stale);
  const onFile =
    comments.placed.wholeFile.length > 0 ? <WholeFileThreads theme={theme} threads={comments.placed.wholeFile} state={comments.threadState} /> : null;
  return (
    <View testID={`pr-file:${file.path}`} style={{ flex: 1, minHeight: 0 }}>
      <View style={{ borderBottomWidth: 1, borderColor: theme.colors.border }}>
        <FileHeader theme={theme} file={file} onToggleViewed={onToggleViewed} onBack={onClose} />
        {file.hasPatch ? (
          <View style={{ paddingHorizontal: 10, paddingBottom: 8, backgroundColor: theme.colors.surface1 }}>
            <CommentHelp theme={theme} />
          </View>
        ) : null}
      </View>
      {message ? (
        // A file that GitHub gives no diff of, such as an image, can have comments all the same.
        onFile ? (
          <ScrollView style={{ flex: 1 }}>
            {onFile}
            {message}
          </ScrollView>
        ) : (
          message
        )
      ) : (
        <FlatList
          ref={keyScroll.listRef}
          {...keyScroll.listProps}
          // Keep the last change above the bottom call bar, even when the
          // file ends at the selected line. Regular scrolling stays unchanged.
          ListFooterComponent={jump?.guide || jump?.draftKey ? <View style={{ height: windowHeight * 0.45 }} /> : null}
          maxToRenderPerBatch={jump?.voice ? 80 : 10}
          updateCellsBatchingPeriod={jump?.voice ? 16 : 50}
          onScrollToIndexFailed={({ index, averageItemLength }) => {
            if (!jump?.voice || jump.guide?.signal.aborted || index !== target) return;
            list.current?.scrollToOffset({ offset: index * Math.max(18, averageItemLength), animated: false });
          }}
          data={expansion.display}
          extraData={{ comments, expansion, fileSuggestions, ask, jump }}
          keyExtractor={rowKey}
          initialNumToRender={80}
          windowSize={15}
          // While a drag is on, the text under the pointer is not selected.
          style={comments.dragging ? NO_SELECT : undefined}
          ListHeaderComponent={
            <>
              {onFile}
              {comments.placed.elsewhere.length > 0 ? (
                <ElsewhereThreads theme={theme} threads={comments.placed.elsewhere} state={comments.threadState} />
              ) : null}
            </>
          }
          renderItem={({ item, index }) => (
            <RowItem
              guided={guidedRow(item, jump)}
              theme={theme}
              prRef={prRef}
              file={file}
              row={item}
              index={index}
              comments={comments}
              expansion={expansion}
              tokens={tokens[index] ?? null}
              suggestions={fileSuggestions}
              ask={ask}
              actions={actions}
            />
          )}
          ListEmptyComponent={<Message theme={theme} icon="FileDiff" text="差分の行がありません。" />}
        />
      )}
    </View>
  );
}

/** Asks the all-files view to scroll to a file; a new token scrolls again to the same file. */
export type Jump = { path: string | null; token: number; voice?: boolean; line?: number; draftKey?: string; guide?: VoiceGuide };

function voiceLine(row: DiffRow, jump: Jump) {
  if (jump.guide?.old || jump.draftKey?.startsWith("LEFT:")) return "oldLine" in row ? row.oldLine : undefined;
  return "newLine" in row ? row.newLine : undefined;
}

function guidedRow(row: DiffRow, jump?: Jump) {
  if (!jump?.guide || jump.guide.signal.aborted || !jump.line) return;
  const n = voiceLine(row, jump);
  if (n !== undefined && n >= jump.line && n <= jump.guide.end) return n === jump.line ? "start" : "rest";
}

/**
 * Every file in one scrolling list, as in GitHub's "Files changed". A viewed file starts folded,
 * and folds or unfolds when its Viewed check changes; the chevron folds any file by hand. A generated
 * file says so in place of its diff, until the user asks for the diff. The file at the top of the view
 * becomes the selected file, so the file list follows the scroll.
 */
export function AllFilesView({
  theme,
  prRef,
  pr,
  files,
  threads,
  actions,
  selected,
  jump,
  onVisibleFile,
  onToggleViewed,
  onStale,
  suggestions,
  ask,
  scrollRef,
}: {
  theme: Theme;
  prRef: PrRef;
  pr: PrDetail;
  files: PrFile[];
  threads: Thread[];
  actions: ReviewActions;
  selected: string | null;
  jump: Jump;
  onVisibleFile: (path: string) => void;
  onToggleViewed: (file: PrFile) => void;
  onStale: () => void;
  suggestions: readonly PlacedSuggestion[];
  ask: AskAgent;
  /** Where the screen's arrow keys find this list, to scroll it without moving to another file. */
  scrollRef?: { current: ScrollControl | null };
}) {
  // Folding set by hand. A change of the Viewed check drops it, so the check decides again.
  const [folded, setFolded] = useState<Map<string, boolean>>(() => new Map());
  const viewedBefore = useRef(new Map<string, string | null>());
  useEffect(() => {
    const changed = files.filter((file) => viewedBefore.current.has(file.path) && viewedBefore.current.get(file.path) !== file.viewedState);
    for (const file of files) viewedBefore.current.set(file.path, file.viewedState);
    if (changed.length > 0) {
      setFolded((current) => {
        const next = new Map(current);
        for (const file of changed) next.delete(file.path);
        return next;
      });
    }
  }, [files]);
  const withDiscussed = (before: ReadonlySet<string>) => discussedFiles(before, threads, suggestions.map((placed) => placed.suggestion));
  const [discussed, setDiscussed] = useState(() => withDiscussed(new Set()));
  useEffect(() => setDiscussed(withDiscussed), [threads, suggestions]);
  const isFolded = (file: PrFile) => folded.get(file.path) ?? file.viewedState === "VIEWED";
  // Files whose diff the user asked for. Kept here, as a file far out of view is not drawn and forgets.
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set());

  const { listRef, listProps } = useKeyScroll<PrFile>(scrollRef);
  const filesRef = useRef(files);
  filesRef.current = files;
  // While the list scrolls to a picked file, the files passing by must not take the selection.
  const jumping = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retries = useRef(0);
  const holdSelection = () => {
    jumping.current = true;
    if (settle.current) clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      jumping.current = false;
    }, 800);
  };
  // The sections drawn now, by path, to put a picked one at the top by where it is on screen.
  const sections = useRef(new Map<string, unknown>());
  // The sections whose diff is still on its way, by path: they will grow.
  const loadingFiles = useRef(new Set<string>());
  const onLoading = useCallback((path: string, loading: boolean) => {
    if (loading) loadingFiles.current.add(path);
    else loadingFiles.current.delete(path);
  }, []);
  // Ends the jump under way, if any.
  const stopJump = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      if (settle.current) clearTimeout(settle.current);
      stopJump.current?.();
    },
    [],
  );
  /** Off the web only: there the jump moves the list itself. */
  const scrollToFile = (index: number) => {
    holdSelection();
    listRef.current?.scrollToIndex({ index, viewPosition: 0, animated: true });
  };
  /**
   * Puts a file at the top in one go, as shared/jump.ts lays out, by where the files are drawn on
   * screen. Scrolling, touching or clicking in the list, or pressing a key, ends it at once. Off the
   * web, where it cannot be read where a file is drawn, the list scrolls to it by its own measure.
   */
  const jumpTo = (index: number) => {
    stopJump.current?.();
    retries.current = 0;
    if (!pointerUi) return scrollToFile(index);
    const scroller = listRef.current?.getScrollableNode();
    let state = startJump(Date.now());
    let timer: ReturnType<typeof setInterval> | null = null;
    let stopOnUser = () => {};
    const stop = () => {
      if (timer) clearInterval(timer);
      stopOnUser();
      if (stopJump.current === stop) stopJump.current = null;
    };
    const placeOf = (path: string) => placeInView(scroller, sections.current.get(path));
    const look = (): JumpLook => {
      const all = filesRef.current;
      const file = all[index];
      const drawn = all.flatMap((candidate, at) => (sections.current.has(candidate.path) ? [at] : []));
      const lastAbove = Math.max(-1, ...drawn.filter((at) => at < index));
      const firstBelow = Math.min(all.length, ...drawn.filter((at) => at > index));
      return {
        now: Date.now(),
        listed: file !== undefined,
        target: file ? placeOf(file.path) : null,
        lastAbove: lastAbove >= 0 && firstBelow === all.length ? placeOf(all[lastAbove].path) : null,
        firstBelow: firstBelow < all.length && lastAbove < 0 ? placeOf(all[firstBelow].path) : null,
        loadingAbove: all.slice(0, index).some((candidate) => loadingFiles.current.has(candidate.path)),
      };
    };
    const step = () => {
      holdSelection();
      const seen = look();
      const move = jumpMove(state, seen);
      let moved = 0;
      if ((move.kind === "place" || move.kind === "walk") && move.by !== 0) moved = scrollViewBy(scroller, move.by) ?? 0;
      else if (move.kind === "find") listRef.current?.scrollToIndex({ index, viewPosition: 0, animated: false });
      const next = afterJumpMove(state, move, moved, seen);
      state = next.state;
      if (next.done) stop();
    };
    stopJump.current = stop;
    stopOnUser = onUserMove(scroller, stop);
    timer = setInterval(step, JUMP_STEP_MS);
    step();
  };
  useEffect(() => {
    if (jump.token === 0 || jump.path === null) return;
    const index = filesRef.current.findIndex((file) => file.path === jump.path);
    if (index < 0) return;
    if (jump.voice) {
      const path = jump.path;
      setFolded(current => new Map(current).set(path, false));
      setShown(current => new Set(current).add(path));
    }
    jumpTo(index);
  }, [jump]);

  // FlatList keeps the first callback it gets, so it reads the latest props through a ref.
  const onVisibleRef = useRef(onVisibleFile);
  onVisibleRef.current = onVisibleFile;
  const viewability = useRef({ itemVisiblePercentThreshold: 10 }).current;
  const onViewable = useRef(({ viewableItems }: { viewableItems: ViewToken<PrFile>[] }) => {
    if (jumping.current) return;
    const first = viewableItems.find((token) => token.isViewable && token.item);
    if (first?.item) onVisibleRef.current(first.item.path);
  }).current;

  if (files.length === 0) return <Message theme={theme} icon="Search" text="一致するファイルはありません。" />;
  return (
    <FlatList
      ref={listRef}
      {...listProps}
      data={files}
      extraData={{ folded, discussed, shown, selected, threads, suggestions, ask, adding: actions.addComment.isPending }}
      keyExtractor={(file) => file.path}
      initialNumToRender={4}
      maxToRenderPerBatch={3}
      windowSize={5}
      viewabilityConfig={viewability}
      onViewableItemsChanged={onViewable}
      // A file that has not been drawn yet has no position: scroll near it, then try again. On the
      // web the jump under way tries again by itself.
      onScrollToIndexFailed={({ index, averageItemLength }) => {
        holdSelection();
        listRef.current?.scrollToOffset({ offset: Math.max(0, averageItemLength * index), animated: false });
        if (pointerUi || retries.current >= 3) return;
        retries.current += 1;
        setTimeout(() => {
          if (index < filesRef.current.length) scrollToFile(index);
        }, 80);
      }}
      contentContainerStyle={{ padding: 10, gap: 12 }}
      ListHeaderComponent={<CommentHelp theme={theme} />}
      renderItem={({ item }) => (
        <FileSection
          sectionRef={(node) => {
            if (node) sections.current.set(item.path, node);
            else sections.current.delete(item.path);
          }}
          onLoading={onLoading}
          theme={theme}
          prRef={prRef}
          pr={pr}
          file={item}
          threads={threads}
          actions={actions}
          selected={item.path === selected}
          collapsed={isFolded(item)}
          onToggleCollapsed={() => setFolded((current) => new Map(current).set(item.path, !isFolded(item)))}
          heldBack={!shown.has(item.path) && isHeldBack(item, discussed.has(item.path))}
          shown={shown.has(item.path)}
          onShow={() => setShown((current) => new Set(current).add(item.path))}
          onToggleViewed={onToggleViewed}
          onStale={onStale}
          suggestions={suggestions}
          ask={ask}
        />
      )}
    />
  );
}

function FileSection({
  sectionRef,
  onLoading,
  theme,
  prRef,
  pr,
  file,
  threads,
  actions,
  selected,
  collapsed,
  onToggleCollapsed,
  heldBack,
  shown,
  onShow,
  onToggleViewed,
  onStale,
  suggestions,
  ask,
}: {
  /** Gets the section's view as it is drawn, and null once it is not. */
  sectionRef: (node: unknown) => void;
  /** Told whether the section's diff is still on its way, and so the section will grow. */
  onLoading: (path: string, loading: boolean) => void;
  theme: Theme;
  prRef: PrRef;
  pr: PrDetail;
  file: PrFile;
  threads: Thread[];
  actions: ReviewActions;
  selected: boolean;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** Whether the diff waits until the user asks for it, whatever its length. */
  heldBack: boolean;
  /** Whether the user asked for the diff. */
  shown: boolean;
  onShow: () => void;
  onToggleViewed: (file: PrFile) => void;
  onStale: () => void;
  suggestions: readonly PlacedSuggestion[];
  ask: AskAgent;
}) {
  // A folded file does not load its diff until it is opened, nor one held back until it is asked for.
  const patch = useFilePatch(prRef, pr.headSha, file.path, file.hasPatch && !collapsed && !heldBack);
  const rows = useMemo(() => (patch.data?.patch ? parsePatch(patch.data.patch) : []), [patch.data]);
  const stale = patch.data?.stale === true;
  useEffect(() => {
    if (stale) onStale();
  }, [stale, onStale]);
  const expansion = useExpansion(prRef, pr, file, rows);
  const comments = useFileComments(prRef, file, expansion.display, threads, actions);
  const tokens = useMemo(() => highlightRows(expansion.display, grammarFor(file.path)), [expansion.display, file.path]);
  const fileSuggestions = useMemo(() => suggestionsByLine(suggestions, file.path), [suggestions, file.path]);
  // A long diff is drawn only when asked, as GitHub does, so the list of all files stays fast.
  const long = rows.length > LARGE_DIFF_ROWS && !shown;
  // Fetching its first diff: once it comes, the section grows.
  const loading = patch.isFetching && patch.data === undefined;
  useEffect(() => onLoading(file.path, loading), [file.path, loading, onLoading]);
  useEffect(() => () => onLoading(file.path, false), [file.path, onLoading]);
  const instead = heldBack ? (
    <HeldBackDiff theme={theme} text="生成されたファイルなので、差分を表示していません。" onShow={onShow} />
  ) : (
    patchMessage(theme, file, patch, stale)
  );

  return (
    <View
      ref={sectionRef}
      testID={`pr-file:${file.path}`}
      style={[
        {
          borderWidth: 1,
          borderColor: selected ? focusRingColor(theme.colors) : theme.colors.border,
          borderRadius: 8,
          overflow: "hidden",
        },
        comments.dragging ? NO_SELECT : null,
      ]}
    >
      <FileHeader theme={theme} file={file} onToggleViewed={onToggleViewed} collapsed={collapsed} onToggleCollapsed={onToggleCollapsed} />
      {collapsed ? null : (
        <View style={{ borderTopWidth: 1, borderColor: theme.colors.border }}>
          {comments.placed.wholeFile.length > 0 ? (
            <WholeFileThreads theme={theme} threads={comments.placed.wholeFile} state={comments.threadState} />
          ) : null}
          {instead ?? (
            <>
              {comments.placed.elsewhere.length > 0 ? (
                <ElsewhereThreads theme={theme} threads={comments.placed.elsewhere} state={comments.threadState} />
              ) : null}
              {long ? <HeldBackDiff theme={theme} text={`差分が ${rows.length} 行あるので、表示していません。`} onShow={onShow} /> : null}
              {(long ? [] : expansion.display).map((row, index) => (
                <RowItem
                  key={rowKey(row, index)}
                  theme={theme}
                  prRef={prRef}
                  file={file}
                  row={row}
                  index={index}
                  comments={comments}
                  expansion={expansion}
                  tokens={tokens[index] ?? null}
                  suggestions={fileSuggestions}
                  ask={ask}
                  actions={actions}
                />
              ))}
            </>
          )}
        </View>
      )}
    </View>
  );
}

/** In place of a diff that is not shown until the user asks, as GitHub's "Load diff": a button for it, and why. */
function HeldBackDiff({ theme, text, onShow }: { theme: Theme; text: string; onShow: () => void }) {
  return (
    <View style={{ alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 20 }}>
      <Button theme={theme} icon="FileDiff" label="差分を表示" onPress={onShow} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.base ?? 14, lineHeight: 20, textAlign: "center" }}>{text}</Text>
    </View>
  );
}

/** The suggestions of one file, by the line they end on, as threads are placed. */
function suggestionsByLine(suggestions: readonly PlacedSuggestion[], path: string): Map<string, PlacedSuggestion[]> {
  const byLine = new Map<string, PlacedSuggestion[]>();
  for (const placed of suggestions) {
    if (placed.suggestion.path !== path) continue;
    const key = lineKey(placed.suggestion.side, placed.suggestion.line);
    byLine.set(key, [...(byLine.get(key) ?? []), placed]);
  }
  return byLine;
}

/** Tabs as four spaces, since a tab has no fixed width in the line. */
const untab = (text: string) => text.replace(/\t/g, "    ");

/**
 * Longer lines (minified code, one-line JSON) are drawn in one color: coloring them would draw
 * one text piece per word.
 */
const MAX_COLORED_LINE = 2000;

const DiffLine = memo(function DiffLine({
  theme,
  row,
  index,
  tokens,
  guided,
  highlighted,
  dragging,
  onGutterPress,
  onPlusDown,
  onPointerOver,
}: {
  theme: Theme;
  row: DiffRow;
  index: number;
  /** Colored parts of the line, or null to draw it in one color. */
  tokens: Token[] | null;
  guided?: "start" | "rest";
  highlighted: boolean;
  dragging: boolean;
  onGutterPress?: () => void;
  onPlusDown?: (index: number) => void;
  onPointerOver: (index: number) => void;
}) {
  const colors = useMemo(() => diffColors(theme.colors), [theme]);
  const selection = useMemo(() => selectionColors(theme.colors), [theme]);
  const syntax = useMemo(() => syntaxColors(theme.colors), [theme]);
  const [hovered, setHovered] = useState(false);
  const font = theme.fontSize?.code ?? 12;
  const lineHeight = Math.round(font * 1.5);
  const code = { fontFamily: MONOSPACE, fontSize: font, lineHeight };
  // Hover and drag need a mouse; on phones the line numbers take a tap instead.
  const pointer = pointerUi
    ? {
        onPointerEnter: () => {
          setHovered(true);
          onPointerOver(index);
        },
        onPointerLeave: () => setHovered(false),
      }
    : {};

  if (row.kind === "expander") return null;
  if (row.kind === "hunk" || row.kind === "note") {
    return (
      <View
        {...pointer}
        style={{ paddingVertical: 2, paddingHorizontal: 8, backgroundColor: row.kind === "hunk" ? colors.hunkBackground : "transparent" }}
      >
        <Text selectable style={{ ...code, color: theme.colors.foregroundMuted }}>
          {row.text}
        </Text>
      </View>
    );
  }
  const numberStyle = { ...code, width: 44, paddingRight: 6, textAlign: "right" as const, fontSize: font - 1, color: theme.colors.foregroundMuted };
  const background = guided
    ? isDarkBackground(theme.colors.surface0) ? "#403460" : "#eee7ff"
    : highlighted ? selection.background
    : row.kind === "expanded"
      ? theme.colors.surface1
    : row.kind === "add"
      ? colors.addBackground
      : row.kind === "del"
        ? colors.deleteBackground
        : "transparent";
  const markerColor = row.kind === "add" ? colors.addMarker : row.kind === "del" ? colors.deleteMarker : theme.colors.foregroundMuted;
  const showPlus = pointerUi && hovered && !dragging && onPlusDown !== undefined;
  // The "+" stays within the line's height, so the next line does not cover its lower edge.
  const plusSize = Math.min(20, lineHeight);
  return (
    <View
      {...pointer}
      testID={guided ? "pr-voice-highlight" : undefined}
      style={{
        flexDirection: "row",
        backgroundColor: background,
        borderLeftWidth: 3,
        borderLeftColor: guided ? "#9663ff" : highlighted ? selection.edge : "transparent",
      }}
    >
      {/*
        Above the marker and the code: the "+" reaches over the marker, and react-native-web's Text
        is positioned, so a later Text would cover that part of it and take its presses.
      */}
      <View style={{ position: "relative", zIndex: 1 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="この行にコメントする"
          disabled={!onGutterPress}
          onPress={onGutterPress}
          style={({ pressed }) => [
            NO_SELECT,
            { flexDirection: "row", backgroundColor: pressed || hovered ? theme.colors.surface2 : "transparent" },
          ]}
        >
          {guided ? (
            <View style={{ width: 88, flexDirection: "row", alignItems: "center" }}>
              <Text style={{ width: 44, textAlign: "center", backgroundColor: guided === "start" ? "#6634cc" : "transparent", color: "#ffffff", fontSize: 11, fontWeight: "700", lineHeight }}>{guided === "start" ? "解説" : ""}</Text>
              <Text style={{ ...numberStyle, fontWeight: "700", color: theme.colors.foreground }}>{row.kind === "del" ? row.oldLine : row.newLine}</Text>
            </View>
          ) : <>
            <Text style={numberStyle}>{row.kind === "add" ? "" : String(row.oldLine)}</Text>
            <Text style={numberStyle}>{row.kind === "del" ? "" : String(row.newLine)}</Text>
          </>}
        </Pressable>
        {showPlus ? (
          <View
            accessible
            accessibilityRole="button"
            accessibilityLabel="この行にコメントする。ドラッグすると複数行を選べる"
            onPointerDown={() => onPlusDown(index)}
            style={[
              NO_SELECT,
              {
                position: "absolute",
                right: -(plusSize / 2 + 1),
                top: Math.round((lineHeight - plusSize) / 2),
                width: plusSize,
                height: plusSize,
                borderRadius: 6,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: selection.plus,
                cursor: "pointer",
                zIndex: 1,
              },
            ]}
          >
            <Icon name="Plus" size={14} color={theme.colors.surface0} />
          </View>
        ) : null}
      </View>
      <Text style={{ ...code, width: 16, paddingLeft: 4, color: markerColor, userSelect: "none" }}>
        {row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}
      </Text>
      <Text
        testID={`pr-line:${row.kind === "del" ? "-" + row.oldLine : (row.kind === "add" ? "+" : "") + row.newLine}`}
        selectable
        style={{ ...code, flex: 1, paddingRight: 8, color: theme.colors.foreground }}
      >
        {row.text === ""
          ? " "
          : tokens && row.text.length <= MAX_COLORED_LINE
            ? tokens.map((token, part) =>
                token.kind === "plain" ? (
                  untab(token.text)
                ) : (
                  <Text key={part} style={{ color: syntax[token.kind] }}>
                    {untab(token.text)}
                  </Text>
                ),
              )
            : untab(row.text)}
      </Text>
    </View>
  );
});

/** Comments on the file as a whole, above its diff or what stands in for that, as on GitHub. */
function WholeFileThreads({ theme, threads, state }: { theme: Theme; threads: Thread[]; state: ThreadState }) {
  return (
    <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderBottomWidth: 1, borderColor: theme.colors.border }}>
      {threads.map((thread) => (
        <ThreadCard key={thread.id} theme={theme} thread={thread} state={state} indent={0} />
      ))}
    </View>
  );
}

function ElsewhereThreads({ theme, threads, state }: { theme: Theme; threads: Thread[]; state: ThreadState }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ padding: 10, gap: 6, borderBottomWidth: 1, borderColor: theme.colors.border }}>
      <Button
        theme={theme}
        icon={open ? "ChevronDown" : "ChevronRight"}
        label={`差分に表示されていない行へのコメント（${threads.length}）`}
        onPress={() => setOpen((value) => !value)}
      />
      {open ? threads.map((thread) => <ThreadCard key={thread.id} theme={theme} thread={thread} state={state} indent={0} />) : null}
    </View>
  );
}

function threadRange(thread: Thread): CommentRange | null {
  if (thread.line === null) return null;
  const end = { side: thread.side === "LEFT" ? ("LEFT" as const) : ("RIGHT" as const), line: thread.line };
  if (thread.startLine === null) return { start: end, end };
  return { start: { side: thread.startSide === "LEFT" ? "LEFT" : "RIGHT", line: thread.startLine }, end };
}

function ThreadCard({ theme, thread, state, indent }: { theme: Theme; thread: Thread; state: ThreadState; indent: number }) {
  const small = theme.fontSize?.sm ?? 12;
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const range = threadRange(thread);
  // What a suggested change in a comment of the thread would replace: the new file's lines it is on.
  const suggestionBase = useMemo(() => (range ? suggestedLinesOf(state.rows, range) : null), [state.rows, thread.line, thread.startLine, thread.side, thread.startSide]);
  // Inline threads sit under their last line, so only a range or a thread that is not inline needs a label.
  const label = thread.wholeFile ? "ファイル全体へのコメント" : range && (indent === 0 || !isSingleLine(range)) ? rangeLabel(range) : null;
  // "引用して返信" puts the quote in the reply field, which then takes the focus.
  const [quoteRequest, setQuoteRequest] = useState(0);
  const quote = (body: string) => {
    appendToDraft(replyDraft(thread.id), quoteOf(body));
    setQuoteRequest((value) => value + 1);
  };
  return (
    <View
      style={{
        marginLeft: indent,
        // Without an indent the card is in a box that keeps it off both edges.
        marginRight: indent === 0 ? 0 : 8,
        marginVertical: 6,
        padding: 10,
        gap: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
      }}
    >
      {thread.resolved || thread.outdated || label ? (
        <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          {thread.resolved ? <Badge theme={theme} spec={{ tone: "success", icon: "CircleCheck", label: "解決済み" }} /> : null}
          {thread.outdated ? <Badge theme={theme} spec={{ tone: "muted", icon: "History", label: "古い差分" }} /> : null}
          {label ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>{label}</Text> : null}
        </View>
      ) : null}
      {thread.comments.map((comment, index) => (
        // Each comment beside its author's avatar, and under a line from the one before, as on GitHub.
        <View
          key={comment.id}
          style={{ flexDirection: "row", gap: 8, ...(index > 0 ? { paddingTop: 10, borderTopWidth: 1, borderColor: theme.colors.border } : {}) }}
        >
          <Avatar theme={theme} login={comment.author} url={comment.avatarUrl} />
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", minHeight: 20 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: small, fontWeight: "700" }}>{comment.author ?? "不明"}</Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>{timeAgo(comment.createdAt)}</Text>
              {comment.pending ? <Badge theme={theme} spec={{ tone: "warning", icon: "Lock", label: "送信前" }} /> : null}
              <View style={{ flex: 1 }} />
              <QuoteButton theme={theme} onPress={() => quote(comment.body)} />
            </View>
            {state.editingId === comment.id ? (
              <Composer
                theme={theme}
                indent={0}
                draftKey={editDraft(comment.id)}
                initial={comment.body}
                submitLabel="保存"
                busy={state.actions.editComment.isPending}
                onClose={() => state.setEditingId(null)}
                onSubmit={(text) =>
                  state.actions.editComment.mutateAsync({ commentId: comment.id, body: text }).then(() => {
                    dropDraft(editDraft(comment.id));
                    state.setEditingId(null);
                  })
                }
              />
            ) : (
              <View testID={commentTag(thread, comment)}>
                <MarkdownBody theme={theme} text={comment.body} images={comment.images} suggestionBase={suggestionBase} />
              </View>
            )}
            {comment.pending && comment.mine && state.editingId !== comment.id ? (
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Button theme={theme} icon="Pencil" label="編集" onPress={() => state.setEditingId(comment.id)} />
                {confirmingDelete === comment.id ? (
                  <>
                    <Button
                      theme={theme}
                      icon="Trash2"
                      label={state.actions.deleteComment.isPending ? "削除中" : "削除する"}
                      disabled={state.actions.deleteComment.isPending}
                      onPress={() => state.actions.deleteComment.mutate(comment.id, { onSettled: () => setConfirmingDelete(null) })}
                    />
                    <Button theme={theme} icon="X" label="やめる" onPress={() => setConfirmingDelete(null)} />
                  </>
                ) : (
                  <Button theme={theme} icon="Trash2" label="削除" onPress={() => setConfirmingDelete(comment.id)} />
                )}
              </View>
            ) : null}
          </View>
        </View>
      ))}
      <ThreadReply
        theme={theme}
        threadId={thread.id}
        actions={state.actions}
        pendingReview={state.pendingReview}
        suggestion={suggestionBase}
        focusRequest={quoteRequest}
        onFocusRequestDone={() => setQuoteRequest(0)}
      />
      <ResolveButton theme={theme} thread={thread} actions={state.actions} />
    </View>
  );
}
