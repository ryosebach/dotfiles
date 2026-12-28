import { useActionHandler, useActionScope, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Loading, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Text, View, type TextInput as NativeTextInput } from "react-native";
import { z } from "zod";
import { prRefSchema, type PrDetail, type PrFile, type PrList, type PrRef, type ReviewEvent, type Stack, type Thread } from "../shared/contracts";
import { prName, prParams, repoName } from "../shared/hosts";
import { ACTIONS, SCOPES } from "./actions";
import { AllFilesView, DiffPane, type AskAgent, type Jump } from "./diff-view";
import { TalkButton } from "./talk-button";
import { moveVoiceFile, registerVoiceNavigation, registerVoiceReview } from "./door";
import { ReferenceRepo, usePreviewOpen } from "./markdown-body";
import { FileList } from "./file-list";
import { filterFiles } from "./filter";
import { InFront, useIsInFront } from "./front";
import { MERGED_BADGE } from "./labels";
import { PrLinkCards } from "./link-preview";
import { OverviewPane, type OverviewControl } from "./overview";
import { sectionOf, startViewing } from "./last-viewed";
import { usePaneLayout } from "./layout";
import { PrereviewPanel, preferredEffort, preferredModel, preferredModelLabel, suggestionKey, useHandledSuggestions, type PlacedSuggestion } from "./prereview";
import { Splitter } from "./splitter";
import { MONOSPACE } from "./palette";
import { Badge, Button, Message, errorText, openOnGitHub, type Theme } from "./parts";
import { useQueryClient } from "@tanstack/react-query";
import { listKey, stackKey, useVoicePatch, useHardRefresh, usePrDetail, usePrStack, usePrefetchPr, usePrereview, usePrereviewActions, useReviewActions, useThreads } from "./queries";
import { StackBar } from "./stack-bar";
import { stackLayer, stackNeighbor } from "./stacks";
import { SubmitDialog } from "./submit-dialog";
import { lineKey, pendingCount, threadCounts } from "./threads";
import type { ScrollControl, ScrollSize } from "./scroll";
import { appendToDraft, newCommentDraft } from "./drafts";
import { editingText, inFront, visibleReview } from "./web";

/** The params are all text. An address from before pull requests had a host leads to github.com. */
const paramsSchema = prRefSchema.extend({ number: z.coerce.number().int().positive() });

const NO_FILES: PrFile[] = [];
const NO_THREADS: Thread[] = [];
const NO_SUGGESTIONS: PlacedSuggestion[] = [];

type DiffMode = "file" | "all";
type ViewMode = DiffMode | "overview";
/**
 * The diff view each pull request was left on, while the app runs. O and A go back to it from the
 * overview. A pull request starts with all its diffs; one file at a time is a switch away (A).
 */
const diffModeByPr = new Map<string, DiffMode>();
const diffModeOf = (key: string): DiffMode => diffModeByPr.get(key) ?? "all";
/**
 * The view each pull request was left on, while the app runs. A pull request opened for the first
 * time starts on its overview; opened again, it comes back where the user was.
 */
const modeByPr = new Map<string, ViewMode>();

/** The pre-review pane on the right; whether it is open and how wide is kept on the device (layout.ts). */
const PANE_MIN = 300;
/** Below this width the screen has no room for the pane; the overview shows the pre-review instead. */
const PANE_SCREEN_MIN = 900;

/** One pull request: its files on the left, the diff of the selected file on the right. */
export function PrReviewScreen({ host, theme, layout, params, openScreen }: PluginScreenProps) {
  // The screen's box, where cards show for the links to pull requests and issues in its texts.
  const root = useRef<View>(null);
  const inFront = useIsInFront();
  const parsed = paramsSchema.safeParse(params);
  if (!parsed.success) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <Message theme={theme} text="開く PR が指定されていません。PR 一覧から選んでください。" />
      </View>
    );
  }
  const prRef = parsed.data;
  // Another pull request of the stack opens in the view the user is in, unless it was opened before.
  const openPr = (number: number, mode: ViewMode) => {
    const ref = { ...prRef, number };
    const key = prName(ref);
    if (!modeByPr.has(key)) modeByPr.set(key, mode);
    // A step in the diff view keeps it for the next pull request too.
    if (mode !== "overview" && !diffModeByPr.has(key)) diffModeByPr.set(key, mode);
    openScreen({ screenId: "pr", params: prParams(ref) });
  };
  return (
    <InFront.Provider value={inFront}>
      {/* A `#123` in the texts on this screen links into this pull request's repository. */}
      <ReferenceRepo.Provider value={repoName(prRef)}>
        <View ref={root} style={{ flex: 1 }}>
          <Review
            key={prName(prRef)}
            hostId={host.id}
            prRef={prRef}
            theme={theme}
            compact={layout.compact}
            onBack={() => openScreen({ screenId: "prs" })}
            onOpenPr={openPr}
          />
          <PrLinkCards theme={theme} root={root} onOpen={(ref) => openScreen({ screenId: "pr", params: prParams(ref) })} />
        </View>
      </ReferenceRepo.Provider>
    </InFront.Provider>
  );
}

function Review({
  hostId,
  prRef,
  theme,
  compact,
  onBack,
  onOpenPr,
}: {
  hostId: string;
  prRef: PrRef;
  theme: Theme;
  compact: boolean;
  onBack: () => void;
  onOpenPr: (number: number, mode: ViewMode) => void;
}) {
  const detail = usePrDetail(prRef);
  const { refreshing, refreshDetail } = useHardRefresh();
  // Kept here rather than in LoadedReview, so new commits do not take the user out of the overview.
  const prKey = prName(prRef);
  // The list puts its cursor here when the user goes back to it, with the row in view as long as it
  // is in the section it was in when this screen was opened. A review takes it to another.
  const inFront = useContext(InFront);
  const queryClient = useQueryClient();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per pull request
  const section = useMemo(() => sectionOf(prRef, queryClient.getQueryData<PrList>(listKey)), [prKey]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the rest comes from `prKey`
  useEffect(() => (inFront ? startViewing(prRef, section) : undefined), [inFront, prKey]);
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
      hostId={hostId}
      prRef={prRef}
      pr={detail.data}
      theme={theme}
      compact={compact}
      refreshing={refreshing}
      mode={mode}
      onModeState={setMode}
      onBack={onBack}
      onOpenPr={onOpenPr}
      onRefresh={() => void refreshDetail(prRef).catch(() => undefined)}
      onStale={onStale}
    />
  );
}

function LoadedReview({
  hostId,
  prRef,
  pr,
  theme,
  compact,
  refreshing,
  mode,
  onModeState,
  onBack,
  onOpenPr,
  onRefresh,
  onStale,
}: {
  hostId: string;
  prRef: PrRef;
  pr: PrDetail;
  theme: Theme;
  compact: boolean;
  refreshing: boolean;
  mode: ViewMode;
  onModeState: (mode: ViewMode) => void;
  onBack: () => void;
  onOpenPr: (number: number, mode: ViewMode) => void;
  onRefresh: () => void;
  onStale: () => void;
}) {
  const threadsQuery = useThreads(prRef);
  const actions = useReviewActions(prRef, pr.headSha);
  const prereview = usePrereview(prRef);
  const stackQuery = usePrStack(prRef);
  const stack = stackQuery.data?.stack ?? null;
  const stackPosition = stackQuery.data?.position ?? null;
  const openInStack = (number: number) => onOpenPr(number, mode);

  // Neighboring layers load in the background, once this page has had its turn, so stepping
  // through the stack shows each page at once: one layer below, and two above, since a review
  // usually goes up the stack. The second layer above starts a little after the first is in.
  const queryClient = useQueryClient();
  const prefetchPr = usePrefetchPr();
  useEffect(() => {
    if (!stack || stackPosition === null) return;
    let cancelled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const later = (work: () => void) => timers.push(setTimeout(() => (cancelled ? undefined : work()), 400));
    const load = (step: number) => {
      const neighbor = stackLayer(stack, stackPosition, step);
      if (!neighbor) return Promise.resolve();
      const ref = { host: prRef.host, owner: prRef.owner, repo: prRef.repo, number: neighbor.number };
      // The same stack, seen from the neighbor: its bar shows without asking GitHub.
      if (!queryClient.getQueryData(stackKey(ref))) queryClient.setQueryData(stackKey(ref), { stack, position: neighbor.position });
      return prefetchPr(ref);
    };
    later(() => {
      void load(-1);
      void load(1).then(() => later(() => void load(2)));
    });
    return () => {
      cancelled = true;
      for (const timer of timers) clearTimeout(timer);
    };
  }, [stack, stackPosition, prRef.host, prRef.owner, prRef.repo, queryClient, prefetchPr]);
  const prereviewActions = usePrereviewActions(prRef);
  const isHandled = useHandledSuggestions();
  // Suggestions show in the diff only for the commit they were written for, and until handled.
  // After the pre-review is archived they come from the plugin's store.
  const suggestions = useMemo<PlacedSuggestion[]>(() => {
    const live = prereview.data?.run?.result;
    const result = live?.headSha === pr.headSha ? live : prereview.data?.history.find((review) => review.headSha === pr.headSha);
    if (!result) return NO_SUGGESTIONS;
    return result.suggestions
      .map((suggestion) => ({ id: suggestionKey(result.headSha, suggestion), suggestion }))
      .filter((placed) => !isHandled(placed.id));
  }, [prereview.data, pr.headSha, isHandled]);
  const [query, setQuery] = useState("");
  const [onlyUnviewed, setOnlyUnviewed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  // The kind of review the submit dialog opens with, or null while it is closed.
  const [submitting, setSubmitting] = useState<ReviewEvent | null>(null);
  const [jump, setJump] = useState<Jump>({ path: null, token: 0 });
  useEffect(() => {
    const signal = jump.guide?.signal;
    if (!signal) return;
    const clear = () => setJump(current => current === jump ? { path: null, token: current.token } : current);
    if (signal.aborted) { clear(); return; }
    signal.addEventListener("abort", clear);
    return () => signal.removeEventListener("abort", clear);
  }, [jump]);
  // In the all-files view, picking a file scrolls the diffs to it.
  const reveal = (path: string) => setJump((current) => ({ path, token: current.token + 1 }));
  // The pre-review pane: beside the overview and the diffs, when the screen is wide enough.
  const [width, setWidth] = useState(0);
  // Until the device's layout is read, the pane stays out, rather than showing at a width the user
  // did not leave it at.
  const paneLayout = usePaneLayout();
  const paneOpen = paneLayout.pane?.open ?? false;
  const paneWidth = paneLayout.pane?.width ?? 400;
  const setPaneOpen = (open: boolean) => {
    paneLayout.change({ open, width: paneWidth });
    paneLayout.save();
  };
  const [chatOpen, setChatOpen] = useState(false);
  const paneFits = !compact && width >= PANE_SCREEN_MIN;
  const sidePane = paneFits && paneOpen;
  // The main area keeps room for the overview, or for the file list and a diff.
  const paneMax = Math.max(PANE_MIN, width - (mode === "overview" ? 480 : 760));
  const shownPaneWidth = Math.min(paneMax, Math.max(PANE_MIN, paneWidth));
  // The width follows the drag and is saved once the drag ends.
  const resizePane = (next: number) => paneLayout.change({ open: true, width: Math.min(paneMax, Math.max(PANE_MIN, Math.round(next))) });
  const togglePane = () => (paneFits ? setPaneOpen(!paneOpen) : setMode("overview"));

  // A question from a comment box goes to the pre-review agent; its answer shows in the agent's
  // conversation, in the pane or, on a narrow screen, on the overview.
  // Filled in below, once setMode exists; the question is sent long after this render.
  const latest = useRef<{ paneFits: boolean; setPaneOpen: (open: boolean) => void; setMode: (mode: ViewMode) => void } | null>(null);
  const { mutateAsync: askMutate, isPending: askBusy } = prereviewActions.ask;
  const cloned = prereview.data?.cloned === true;
  const hasAgent = prereview.data?.run !== null && prereview.data?.run !== undefined;
  const ask = useMemo<AskAgent>(
    () =>
      cloned
        ? {
            busy: askBusy,
            startsWith: hasAgent ? null : preferredModelLabel(),
            send: async (text: string) => {
              await askMutate({ headSha: pr.headSha, provider: preferredModel(), effort: preferredEffort() ?? undefined, text });
              if (latest.current?.paneFits) latest.current.setPaneOpen(true);
              else latest.current?.setMode("overview");
              setChatOpen(true);
            },
          }
        : null,
    [cloned, hasAgent, askBusy, askMutate, pr.headSha],
  );

  // The overview scrolls with J and K, and opens the merge dialog that M asks for.
  const overviewControl = useRef<OverviewControl | null>(null);
  const [mergeAsked, setMergeAsked] = useState(false);
  const prKey = prName(prRef);
  const setMode = (next: ViewMode) => {
    if (next !== "overview") {
      diffModeByPr.set(prKey, next);
      setMergeAsked(false);
    }
    // The file list comes back from the overview at the top; it scrolls to the selected file.
    if (mode === "overview" && next !== "overview") setFollowToken((value) => value + 1);
    onModeState(next);
    // The all-files view opens where the user was, not at the top.
    if (next === "all" && selected) reveal(selected);
  };
  /** Leaves the overview for the diff view the user had. */
  const showDiff = () => setMode(diffModeOf(prKey));
  latest.current = { paneFits, setPaneOpen, setMode };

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
    if (jump.voice) setJump({ path: null, token: jump.token });
    setSelected(path);
    const view = mode === "overview" ? diffModeOf(prKey) : mode;
    if (mode === "overview") onModeState(view);
    if (view === "all") reveal(path);
  };
  const selectByKey = (path: string) => {
    setFollowToken((value) => value + 1);
    showFile(path);
  };
  const selectByClick = showFile;
  const submitReady = threadsQuery.isSuccess && !threadsQuery.data.truncated;

  // Keys of this screen. Letter keys do nothing while the user types in the filter or a comment,
  // and none work while an image is open over the whole window.
  const previewing = usePreviewOpen();
  const scope = useActionScope(SCOPES.review, { active: !previewing });
  const root = useRef<View>(null);
  const patch = useVoicePatch();
  useLayoutEffect(() => {
    if (!scope || previewing || submitting) return;
    return registerVoiceReview((readText, positionOnly) => {
      const line = jump.path === selected && jump.line ? (jump.guide?.old ? -jump.line : jump.line) : undefined;
      const frame = visibleReview(root.current, hostId, prRef.number, mode, selected, readText, line, positionOnly);
      if (!frame) return null;
      frame.source = {
        ref: prRef, headSha: pr.headSha, files, truncated: pr.filesTruncated,
        ask: ask && !ask.busy ? { label: ask.startsWith ? ask.startsWith + " を起動して聞く" : "PR のエージェントに聞く",
          send: async text => { if (!inFront(root.current)) throw new Error("PR を確認してください"); await ask.send(text); } } : undefined,
        async load(path) {
          const file = files.find(f => f.path === path);
          if (!file?.hasPatch || file.generated || !inFront(root.current)) return { patch: null, stale: true };
          return patch(prRef, pr.headSha, path);
        },
      };
      return frame;
    });
  }, [scope, previewing, submitting, hostId, prRef, pr.headSha, pr.filesTruncated, files, patch, mode, selected, jump, ask]);
  useLayoutEffect(() => {
    if (!scope || previewing || submitting) return;
    return registerVoiceNavigation({
      hostId, pr: prRef,
      jump({ path, line, headSha, guide, draft }) {
        if (headSha !== pr.headSha || editingText() || !inFront(root.current)) return null;
        if (!visible.some(f => f.path === path)) return "ファイルの絞り込みを解除してください";
        if (line !== undefined && (!Number.isSafeInteger(line) || line < 1)) return null;
        if (guide && (guide.signal?.aborted !== false || !line || !Number.isSafeInteger(guide.end) ||
            guide.end < line || guide.end - line > 30 || !files.some(f => f.path === path && f.hasPatch && !f.generated))) return null;
        let draftKey: string | undefined;
        if (draft) {
          if (guide || !line || !draft.text.trim() || draft.text.length > 4000) return null;
          draftKey = lineKey(draft.old ? "LEFT" : "RIGHT", line);
          appendToDraft(newCommentDraft(prRef, path, draftKey), draft.text.trim());
        }
        selectByKey(path);
        if (line) onModeState("file");
        setJump(prev => ({ path, token: prev.token + 1, voice: true, line, guide, draftKey }));
        if (draft) return "行コメント欄に転記しました。送信前に確認してください";
        if (guide) return path.split("/").pop() + (guide.old ? " 変更前 " : " ") + line + (guide.end === line ? "" : "〜" + guide.end) + " 行目";
        return path.split("/").pop() + (line ? " の " + line + " 行目へ" : " へ");
      },
      step(direction) {
        if (editingText() || !inFront(root.current)) return null;
        return moveVoiceFile(visible, mode === "overview" ? null : selected, direction, selectByKey);
      },
    });
  });
  const step = (offset: number) => {
    if (visible.length === 0) return;
    const index = visible.findIndex((candidate) => candidate.path === selected);
    if (mode === "overview") return overviewControl.current?.scroll(offset > 0 ? 1 : -1, "part");
    const next = index < 0 ? (offset > 0 ? 0 : visible.length - 1) : Math.max(0, Math.min(visible.length - 1, index + offset));
    selectByKey(visible[next].path);
  };
  // The arrows scroll whatever is on screen, the overview or the diffs, and never change the file.
  // While a text field has the focus they stay with its caret.
  const diffScroll = useRef<ScrollControl | null>(null);
  const scrollView = (direction: 1 | -1, size: ScrollSize) => {
    if (editingText()) return { handled: false as const };
    (mode === "overview" ? overviewControl.current : diffScroll.current)?.scroll(direction, size);
  };
  useActionHandler(ACTIONS.scrollDown.id, () => scrollView(1, "line"), { scope });
  useActionHandler(ACTIONS.scrollUp.id, () => scrollView(-1, "line"), { scope });
  useActionHandler(ACTIONS.pageDown.id, () => scrollView(1, "half"), { scope });
  useActionHandler(ACTIONS.pageUp.id, () => scrollView(-1, "half"), { scope });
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
  // The pull request's address, whichever view is on screen, as a browser copies the page's.
  const toast = useToast();
  const copyLink = () => {
    copyText(pr.url).then(
      () => toast.show("PR のリンクをコピーしました", { variant: "success" }),
      () => toast.error("PR のリンクをコピーできませんでした"),
    );
  };
  useActionHandler(ACTIONS.copyLink.id, copyLink, { scope });
  useActionHandler(ACTIONS.reviewRefresh.id, onRefresh, { scope });
  useActionHandler(ACTIONS.reviewSubmit.id, () => (submitReady && pr.state === "OPEN" ? setSubmitting("COMMENT") : undefined), { scope });
  useActionHandler(ACTIONS.reviewSubmitApprove.id, () => (submitReady && pr.state === "OPEN" ? setSubmitting("APPROVE") : undefined), { scope });
  useActionHandler(ACTIONS.reviewBack.id, onBack, { scope });
  useActionHandler(ACTIONS.viewToggle.id, () => (mode === "overview" ? showDiff() : setMode(mode === "file" ? "all" : "file")), { scope });
  useActionHandler(ACTIONS.viewOverview.id, () => (mode === "overview" ? showDiff() : setMode("overview")), { scope });
  useActionHandler(ACTIONS.prereviewPane.id, togglePane, { scope });
  const stepStack = (step: 1 | -1) => {
    const number = stackNeighbor(stack, stackPosition, step);
    if (number !== null) openInStack(number);
  };
  useActionHandler(ACTIONS.stackNext.id, () => stepStack(1), { scope, enabled: stack !== null });
  useActionHandler(ACTIONS.stackPrevious.id, () => stepStack(-1), { scope, enabled: stack !== null });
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
        prereview={prereview}
        prereviewActions={prereviewActions}
        inlinePrereview={!paneFits}
        prereviewChat={{ open: chatOpen, onOpen: setChatOpen }}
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
        suggestions={suggestions}
        ask={ask}
        scrollRef={diffScroll}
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
      suggestions={suggestions}
      ask={ask}
      scrollRef={diffScroll}
      jump={jump.path === file.path ? jump : undefined}
    />
  ) : (
    <Message
      theme={theme}
      icon="FileDiff"
      text={files.length === 0 ? "変更されたファイルはありません。" : "ファイル一覧から、差分を見るファイルを選んでください。"}
    />
  );

  return (
    <View ref={root} style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <Header
        hostId={hostId}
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
        diffMode={diffModeOf(prKey)}
        onMode={setMode}
        paneOpen={sidePane}
        onTogglePane={togglePane}
        stack={stack}
        stackPosition={stackPosition}
        onOpenInStack={openInStack}
        onBack={onBack}
        onRefresh={onRefresh}
        onCopyLink={copyLink}
        onSubmit={() => setSubmitting("COMMENT")}
      />
      <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
        <View style={{ flex: 1, minWidth: 0 }}>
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
        </View>
        {sidePane ? (
          <>
            <Splitter theme={theme} width={shownPaneWidth} onWidth={resizePane} onEnd={paneLayout.save} />
            <View style={{ width: shownPaneWidth }}>
              <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }}>
                <PrereviewPanel
                  theme={theme}
                  pr={pr}
                  status={prereview.data}
                  loading={prereview.isPending}
                  error={prereview.error}
                  actions={prereviewActions}
                  onOpenFile={showFile}
                  variant="side"
                  chatOpen={chatOpen}
                  onChatOpen={setChatOpen}
                  onClose={() => setPaneOpen(false)}
                  stack={stack ? { stack, position: stackPosition } : null}
                />
              </ScrollView>
            </View>
          </>
        ) : null}
      </View>
      <SubmitDialog
        theme={theme}
        prRef={prRef}
        pending={pending}
        actions={actions}
        open={submitting !== null}
        initialEvent={submitting ?? "COMMENT"}
        onClose={() => setSubmitting(null)}
      />
    </View>
  );
}

function Header({
  hostId,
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
  paneOpen,
  onTogglePane,
  stack,
  stackPosition,
  onOpenInStack,
  onBack,
  onRefresh,
  onCopyLink,
  onSubmit,
}: {
  hostId: string;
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
  paneOpen: boolean;
  onTogglePane: () => void;
  stack: Stack | null;
  stackPosition: number | null;
  onOpenInStack: (number: number) => void;
  onBack: () => void;
  onRefresh: () => void;
  onCopyLink: () => void;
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
        <Button theme={theme} icon="Sparkles" label="事前レビュー" active={paneOpen} shortcut={ACTIONS.prereviewPane.id} onPress={onTogglePane} />
        <Button
          theme={theme}
          icon="RefreshCw"
          label={refreshing ? "取得中" : "再取得"}
          disabled={refreshing}
          shortcut={ACTIONS.reviewRefresh.id}
          onPress={onRefresh}
        />
        <Button theme={theme} icon="ExternalLink" label="GitHub" onPress={() => openOnGitHub(pr.url)} />
        <Button theme={theme} icon="Link" label="リンクをコピー" shortcut={ACTIONS.copyLink.id} onPress={onCopyLink} />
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
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <Text testID="pr-voice-title" selectable style={{ flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize?.xl ?? 18, fontWeight: "700" }}>
          {pr.title}
        </Text>
        <TalkButton theme={theme} hostId={hostId} />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {pr.state === "MERGED" ? <Badge theme={theme} spec={MERGED_BADGE} /> : null}
        {pr.state === "CLOSED" ? <Badge theme={theme} spec={{ tone: "danger", icon: "CircleX", label: "クローズ" }} /> : null}
        {pr.isDraft ? <Badge theme={theme} spec={{ tone: "muted", icon: "PencilLine", label: "下書き" }} /> : null}
        {pending > 0 ? <Badge theme={theme} spec={{ tone: "warning", icon: "Lock", label: `送信前のコメント ${pending} 件` }} /> : null}
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>
          {`${repoName(prRef)} #${prRef.number}`}
          {pr.author ? `  ${pr.author}` : ""}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, fontFamily: MONOSPACE }}>{`${pr.baseRef} ← ${pr.headRef}`}</Text>
      </View>
      {stack ? <StackBar theme={theme} stack={stack} position={stackPosition} onOpen={onOpenInStack} /> : null}
      {threadsError ? (
        <Text style={{ color: theme.colors.statusWarning, fontSize: small }}>{`コメントを取得できませんでした。${threadsError}`}</Text>
      ) : null}
      {threadsTruncated ? (
        <Text style={{ color: theme.colors.statusWarning, fontSize: small }}>コメントのスレッドは最初の 100 件だけを表示しています。</Text>
      ) : null}
    </View>
  );
}
