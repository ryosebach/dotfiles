import { useActionHandler, useActionScope, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Loading } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View, type TextInput as NativeTextInput } from "react-native";
import { z } from "zod";
import type { PrDetail, PrFile, PrRef, Thread } from "../shared/contracts";
import { ACTIONS, SCOPES } from "./actions";
import { AllFilesView, DiffPane, type Jump } from "./diff-view";
import { FileList } from "./file-list";
import { filterFiles } from "./filter";
import { OverviewPane, type OverviewControl } from "./overview";
import { MONOSPACE } from "./palette";
import { Badge, Button, Message, errorText, openOnGitHub, type Theme } from "./parts";
import { useHardRefresh, usePrDetail, useReviewActions, useThreads } from "./queries";
import { SubmitDialog } from "./submit-dialog";
import { pendingCount, threadCounts } from "./threads";

const paramsSchema = z.object({
  owner: z.string().regex(/^[A-Za-z0-9_.-]+$/),
  repo: z.string().regex(/^[A-Za-z0-9_.-]+$/),
  number: z.coerce.number().int().positive(),
});

const NO_FILES: PrFile[] = [];
const NO_THREADS: Thread[] = [];

type DiffMode = "file" | "all";
type ViewMode = DiffMode | "overview";
/**
 * The diff view the user picked last, kept while the app runs. O and A go back to it from the
 * overview, and every pull request uses it.
 */
let lastMode: DiffMode = "file";
/**
 * The view each pull request was left on, while the app runs. A pull request opened for the first
 * time starts on its overview; opened again, it comes back where the user was.
 */
const modeByPr = new Map<string, ViewMode>();

/** One pull request: its files on the left, the diff of the selected file on the right. */
export function PrReviewScreen({ theme, layout, params, openScreen }: PluginScreenProps) {
  const parsed = paramsSchema.safeParse(params);
  if (!parsed.success) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <Message theme={theme} text="開く PR が指定されていません。PR 一覧から選んでください。" />
      </View>
    );
  }
  const prRef = parsed.data;
  return (
    <Review
      key={`${prRef.owner}/${prRef.repo}#${prRef.number}`}
      prRef={prRef}
      theme={theme}
      compact={layout.compact}
      onBack={() => openScreen({ screenId: "prs" })}
    />
  );
}

function Review({ prRef, theme, compact, onBack }: { prRef: PrRef; theme: Theme; compact: boolean; onBack: () => void }) {
  const detail = usePrDetail(prRef);
  const { refreshing, refreshDetail } = useHardRefresh();
  // Kept here rather than in LoadedReview, so new commits do not take the user out of the overview.
  const prKey = `${prRef.owner}/${prRef.repo}#${prRef.number}`;
  const [mode, setModeState] = useState<ViewMode>(() => modeByPr.get(prKey) ?? "overview");
  const setMode = useCallback(
    (next: ViewMode) => {
      modeByPr.set(prKey, next);
      setModeState(next);
    },
    [prKey],
  );
  const refetchDetail = detail.refetch;
  const onStale = useCallback(() => void refetchDetail(), [refetchDetail]);

  if (detail.isPending) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <Loading />
      </View>
    );
  }
  if (detail.isError) {
    return (
      <View style={{ flex: 1, padding: 12, gap: 8, backgroundColor: theme.colors.surface0 }}>
        <View style={{ flexDirection: "row" }}>
          <Button theme={theme} icon="ChevronLeft" label="PR 一覧" onPress={onBack} />
        </View>
        <Message theme={theme} text={`PR を取得できませんでした。${errorText(detail.error)}`} />
      </View>
    );
  }
  return (
    <LoadedReview
      // A new head commit starts the review state over, so nothing refers to lines of the old diff.
      key={detail.data.headSha}
      prRef={prRef}
      pr={detail.data}
      theme={theme}
      compact={compact}
      refreshing={refreshing}
      mode={mode}
      onModeState={setMode}
      onBack={onBack}
      onRefresh={() => void refreshDetail(prRef).catch(() => undefined)}
      onStale={onStale}
    />
  );
}

function LoadedReview({
  prRef,
  pr,
  theme,
  compact,
  refreshing,
  mode,
  onModeState,
  onBack,
  onRefresh,
  onStale,
}: {
  prRef: PrRef;
  pr: PrDetail;
  theme: Theme;
  compact: boolean;
  refreshing: boolean;
  mode: ViewMode;
  onModeState: (mode: ViewMode) => void;
  onBack: () => void;
  onRefresh: () => void;
  onStale: () => void;
}) {
  const threadsQuery = useThreads(prRef);
  const actions = useReviewActions(prRef, pr.headSha);
  const [query, setQuery] = useState("");
  const [onlyUnviewed, setOnlyUnviewed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [jump, setJump] = useState<Jump>({ path: null, token: 0 });
  // In the all-files view, picking a file scrolls the diffs to it.
  const reveal = (path: string) => setJump((current) => ({ path, token: current.token + 1 }));
  // The overview scrolls with J and K, and opens the merge dialog that M asks for.
  const overviewControl = useRef<OverviewControl | null>(null);
  const [mergeAsked, setMergeAsked] = useState(false);
  const setMode = (next: ViewMode) => {
    if (next !== "overview") {
      lastMode = next;
      setMergeAsked(false);
    }
    // The file list comes back from the overview at the top; it scrolls to the selected file.
    if (mode === "overview" && next !== "overview") setFollowToken((value) => value + 1);
    onModeState(next);
    // The all-files view opens where the user was, not at the top.
    if (next === "all" && selected) reveal(selected);
  };
  /** Leaves the overview for the diff view the user had. */
  const showDiff = () => setMode(lastMode);

  const files = pr.files ?? NO_FILES;
  const threads = threadsQuery.data?.threads ?? NO_THREADS;
  const visible = useMemo(() => filterFiles(files, { query, onlyUnviewed }), [files, query, onlyUnviewed]);
  const counts = useMemo(() => threadCounts(threads), [threads]);
  const pending = useMemo(() => pendingCount(threads), [threads]);

  // On a wide screen the diff pane is always on screen, so it starts with the first file.
  useEffect(() => {
    if (!compact && selected === null && visible.length > 0) setSelected(visible[0].path);
  }, [compact, selected, visible]);

  const { mutate: setViewed } = actions.viewed;
  const toggleViewed = useCallback((file: PrFile) => setViewed({ path: file.path, viewed: file.viewedState !== "VIEWED" }), [setViewed]);

  const file = files.find((candidate) => candidate.path === selected) ?? null;
  const filterRef = useRef<NativeTextInput>(null);
  const [followToken, setFollowToken] = useState(0);
  // Picking a file shows its diff, from the overview as well.
  const showFile = (path: string) => {
    setSelected(path);
    const view = mode === "overview" ? lastMode : mode;
    if (mode === "overview") onModeState(view);
    if (view === "all") reveal(path);
  };
  const selectByKey = (path: string) => {
    setFollowToken((value) => value + 1);
    showFile(path);
  };
  const selectByClick = showFile;
  const submitReady = threadsQuery.isSuccess && !threadsQuery.data.truncated;

  // Keys of this screen. Letter keys do nothing while the user types in the filter or a comment.
  const scope = useActionScope(SCOPES.review);
  const step = (offset: number) => {
    if (visible.length === 0) return;
    const index = visible.findIndex((candidate) => candidate.path === selected);
    if (mode === "overview") return overviewControl.current?.scroll(offset > 0 ? 1 : -1);
    const next = index < 0 ? (offset > 0 ? 0 : visible.length - 1) : Math.max(0, Math.min(visible.length - 1, index + offset));
    selectByKey(visible[next].path);
  };
  const nextUnviewed = () => {
    const index = visible.findIndex((candidate) => candidate.path === selected);
    // From the overview the search starts at the selected file itself.
    const from = index < 0 ? 0 : mode === "overview" ? index : index + 1;
    const after = [...visible.slice(from), ...visible.slice(0, from)];
    const target = after.find((candidate) => candidate.viewedState !== "VIEWED");
    if (target) selectByKey(target.path);
  };
  useActionHandler(ACTIONS.fileNext.id, () => step(1), { scope });
  useActionHandler(ACTIONS.fileOnlyUnviewed.id, () => setOnlyUnviewed((value) => !value), { scope, enabled: mode !== "overview" });
  useActionHandler(
    ACTIONS.reviewMerge.id,
    () => {
      setMergeAsked(true);
      if (mode !== "overview") setMode("overview");
    },
    { scope },
  );
  useActionHandler(ACTIONS.filePrevious.id, () => step(-1), { scope });
  useActionHandler(ACTIONS.fileUnviewed.id, nextUnviewed, { scope });
  // The overview shows no file, so V does not mark one that is out of sight.
  useActionHandler(ACTIONS.fileViewed.id, () => (file ? toggleViewed(file) : undefined), { scope, enabled: mode !== "overview" });
  // From the overview, / brings the file list back and puts the cursor in its filter once it is drawn.
  const [focusFilter, setFocusFilter] = useState(false);
  useEffect(() => {
    if (!focusFilter || mode === "overview") return;
    setFocusFilter(false);
    filterRef.current?.focus();
  }, [focusFilter, mode]);
  useActionHandler(
    ACTIONS.fileFilter.id,
    () => {
      if (mode !== "overview") return filterRef.current?.focus();
      showDiff();
      setFocusFilter(true);
    },
    { scope },
  );
  useActionHandler(ACTIONS.fileGitHub.id, () => (mode === "overview" ? openOnGitHub(pr.url) : file ? openOnGitHub(file.githubUrl) : undefined), {
    scope,
  });
  useActionHandler(ACTIONS.reviewRefresh.id, onRefresh, { scope });
  useActionHandler(ACTIONS.reviewSubmit.id, () => (submitReady && pr.state === "OPEN" ? setSubmitting(true) : undefined), { scope });
  useActionHandler(ACTIONS.reviewBack.id, onBack, { scope });
  useActionHandler(ACTIONS.viewToggle.id, () => (mode === "overview" ? showDiff() : setMode(mode === "file" ? "all" : "file")), { scope });
  useActionHandler(ACTIONS.viewOverview.id, () => (mode === "overview" ? showDiff() : setMode("overview")), { scope });
  const list = (
    <FileList
      theme={theme}
      files={files}
      visible={visible}
      selected={selected}
      threadCounts={counts}
      onSelect={selectByClick}
      onToggleViewed={toggleViewed}
      query={query}
      onQuery={setQuery}
      onlyUnviewed={onlyUnviewed}
      onOnlyUnviewed={setOnlyUnviewed}
      truncated={pr.filesTruncated}
      filterRef={filterRef}
      showKeys={!compact}
      followToken={followToken}
    />
  );
  const diff =
    mode === "overview" ? (
      <OverviewPane
        theme={theme}
        prRef={prRef}
        pr={pr}
        compact={compact}
        threads={threads}
        threadsLoaded={threadsQuery.isSuccess}
        threadsTruncated={threadsQuery.data?.truncated === true}
        pending={pending}
        actions={actions}
        onOpenFile={showFile}
        controlRef={overviewControl}
        mergeAsked={mergeAsked}
        onMergeAsked={() => setMergeAsked(false)}
      />
    ) : mode === "all" ? (
      <AllFilesView
        theme={theme}
        prRef={prRef}
        pr={pr}
        files={visible}
        threads={threads}
        actions={actions}
        selected={selected}
        jump={jump}
        onVisibleFile={setSelected}
        onToggleViewed={toggleViewed}
        onStale={onStale}
      />
    ) : file ? (
    <DiffPane
      key={file.path}
      theme={theme}
      prRef={prRef}
      pr={pr}
      file={file}
      threads={threads}
      actions={actions}
      onToggleViewed={toggleViewed}
      onClose={compact ? () => setSelected(null) : undefined}
      onStale={onStale}
    />
  ) : (
    <Message
      theme={theme}
      icon="FileDiff"
      text={files.length === 0 ? "変更されたファイルはありません。" : "ファイル一覧から、差分を見るファイルを選んでください。"}
    />
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <Header
        theme={theme}
        prRef={prRef}
        pr={pr}
        compact={compact}
        refreshing={refreshing}
        pending={pending}
        threadsError={threadsQuery.isError ? errorText(threadsQuery.error) : null}
        threadsTruncated={threadsQuery.data?.truncated === true}
        // The dialog shows how many pending comments go out, so it opens only when that number is complete.
        submitReady={submitReady}
        mode={mode}
        diffMode={lastMode}
        onMode={setMode}
        onBack={onBack}
        onRefresh={onRefresh}
        onSubmit={() => setSubmitting(true)}
      />
      {compact ? (
        <View style={{ flex: 1, minHeight: 0 }}>{mode !== "file" || file ? diff : list}</View>
      ) : mode === "overview" ? (
        // The overview is about the whole pull request, so it takes the width of the file list too.
        <View style={{ flex: 1, minHeight: 0 }}>{diff}</View>
      ) : (
        <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
          <View style={{ width: 320, borderRightWidth: 1, borderColor: theme.colors.border }}>{list}</View>
          <View style={{ flex: 1, minWidth: 0 }}>{diff}</View>
        </View>
      )}
      <SubmitDialog theme={theme} prRef={prRef} pending={pending} actions={actions} open={submitting} onClose={() => setSubmitting(false)} />
    </View>
  );
}

function Header({
  theme,
  prRef,
  pr,
  compact,
  refreshing,
  pending,
  threadsError,
  threadsTruncated,
  submitReady,
  mode,
  diffMode,
  onMode,
  onBack,
  onRefresh,
  onSubmit,
}: {
  theme: Theme;
  prRef: PrRef;
  pr: PrDetail;
  compact: boolean;
  refreshing: boolean;
  pending: number;
  threadsError: string | null;
  threadsTruncated: boolean;
  submitReady: boolean;
  mode: ViewMode;
  /** The diff view that O and A go back to from the overview. */
  diffMode: DiffMode;
  onMode: (mode: ViewMode) => void;
  onBack: () => void;
  onRefresh: () => void;
  onSubmit: () => void;
}) {
  const small = theme.fontSize?.sm ?? 12;
  const open = pr.state === "OPEN";
  return (
    <View style={{ padding: compact ? 12 : 16, gap: 8, borderBottomWidth: 1, borderColor: theme.colors.border }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Button theme={theme} icon="ChevronLeft" label="PR 一覧" shortcut={ACTIONS.reviewBack.id} onPress={onBack} />
        <View style={{ flex: 1 }} />
        <Button
          theme={theme}
          icon="MessagesSquare"
          label="概要"
          active={mode === "overview"}
          shortcut={mode === "overview" ? undefined : ACTIONS.viewOverview.id}
          onPress={() => onMode("overview")}
        />
        <Button
          theme={theme}
          icon="FileText"
          label="ファイルごと"
          active={mode === "file"}
          shortcut={mode === "all" ? ACTIONS.viewToggle.id : mode === "overview" && diffMode === "file" ? ACTIONS.viewOverview.id : undefined}
          onPress={() => onMode("file")}
        />
        <Button
          theme={theme}
          icon="Files"
          label="すべて"
          active={mode === "all"}
          shortcut={mode === "file" ? ACTIONS.viewToggle.id : mode === "overview" && diffMode === "all" ? ACTIONS.viewOverview.id : undefined}
          onPress={() => onMode("all")}
        />
        <Button
          theme={theme}
          icon="RefreshCw"
          label={refreshing ? "取得中" : "再取得"}
          disabled={refreshing}
          shortcut={ACTIONS.reviewRefresh.id}
          onPress={onRefresh}
        />
        <Button theme={theme} icon="ExternalLink" label="GitHub" onPress={() => openOnGitHub(pr.url)} />
        {open ? (
          <Button
            theme={theme}
            icon="Send"
            label={`レビューを送信（${pending}）`}
            active={pending > 0}
            disabled={!submitReady}
            shortcut={ACTIONS.reviewSubmit.id}
            onPress={onSubmit}
          />
        ) : null}
      </View>
      <Text selectable style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.xl ?? 18, fontWeight: "700" }}>
        {pr.title}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {pr.state === "MERGED" ? <Badge theme={theme} spec={{ tone: "success", icon: "GitMerge", label: "マージ済み" }} /> : null}
        {pr.state === "CLOSED" ? <Badge theme={theme} spec={{ tone: "danger", icon: "CircleX", label: "クローズ" }} /> : null}
        {pr.isDraft ? <Badge theme={theme} spec={{ tone: "muted", icon: "PencilLine", label: "下書き" }} /> : null}
        {pending > 0 ? <Badge theme={theme} spec={{ tone: "warning", icon: "Lock", label: `送信前のコメント ${pending} 件` }} /> : null}
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>
          {`${prRef.owner}/${prRef.repo} #${prRef.number}`}
          {pr.author ? `  ${pr.author}` : ""}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, fontFamily: MONOSPACE }}>{`${pr.baseRef} ← ${pr.headRef}`}</Text>
      </View>
      {threadsError ? (
        <Text style={{ color: theme.colors.statusWarning, fontSize: small }}>{`コメントを取得できませんでした。${threadsError}`}</Text>
      ) : null}
      {threadsTruncated ? (
        <Text style={{ color: theme.colors.statusWarning, fontSize: small }}>コメントのスレッドは最初の 100 件だけを表示しています。</Text>
      ) : null}
    </View>
  );
}
