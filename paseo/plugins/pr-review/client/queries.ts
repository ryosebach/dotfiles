import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import {
  HEAD_MOVED_MESSAGE,
  addCommentRpc,
  deleteCommentRpc,
  editCommentRpc,
  filePatchRpc,
  fileTextRpc,
  listPrsRpc,
  mergePrRpc,
  postCommentRpc,
  prDetailRpc,
  prOverviewRpc,
  prStackRpc,
  prThreadsRpc,
  prereviewArchiveRpc,
  prereviewAskRpc,
  prereviewRereviewRpc,
  prereviewStackStartRpc,
  prereviewStartRpc,
  prereviewModelsRpc,
  prereviewStatusRpc,
  replyRpc,
  resolveThreadRpc,
  setViewedRpc,
  submitReviewRpc,
  type MergeMethod,
  type PrDetail,
  type PrRef,
  type PrereviewEffort,
  type PrereviewModel,
  type ReviewEvent,
  type Thread,
} from "../shared/contracts";
import { autoStatusRpc } from "../shared/auto";
import { FALLBACK_PREREVIEW_MODELS } from "../shared/models";
import { useScreenQuery } from "./front";
import { errorText } from "./parts";

/** The list follows new review requests on its own; the daemon asks GitHub at most once a minute. */
const LIST_REFRESH_MS = 2 * 60_000;

export const listKey = ["prs"] as const;
export const detailKey = (ref: PrRef) => ["pr", ref.host, ref.owner, ref.repo, ref.number] as const;
export const threadsKey = (ref: PrRef) => ["threads", ref.host, ref.owner, ref.repo, ref.number] as const;
export const overviewKey = (ref: PrRef) => ["overview", ref.host, ref.owner, ref.repo, ref.number] as const;
export const prereviewKey = (ref: PrRef) => ["prereview", ref.host, ref.owner, ref.repo, ref.number] as const;
export const stackKey = (ref: PrRef) => ["stack", ref.host, ref.owner, ref.repo, ref.number] as const;
const patchKey = (ref: PrRef, headSha: string, path: string | null) => ["patch", ref.host, ref.owner, ref.repo, ref.number, headSha, path] as const;

export function usePrList() {
  const listPrs = useRpc(listPrsRpc);
  return useScreenQuery({
    queryKey: listKey,
    queryFn: () => listPrs({}),
    refetchInterval: LIST_REFRESH_MS,
    refetchOnWindowFocus: true,
    staleTime: 30_000,
  });
}

export function usePrDetail(ref: PrRef) {
  const prDetail = useRpc(prDetailRpc);
  return useScreenQuery({ queryKey: detailKey(ref), queryFn: () => prDetail(ref), staleTime: 30_000 });
}

export function useThreads(ref: PrRef) {
  const prThreads = useRpc(prThreadsRpc);
  return useScreenQuery({ queryKey: threadsKey(ref), queryFn: () => prThreads(ref), staleTime: 15_000, refetchOnWindowFocus: true });
}

/** The GitHub stack of a pull request, for the stack bar. */
export function usePrStack(ref: PrRef) {
  const prStack = useRpc(prStackRpc);
  return useScreenQuery({ queryKey: stackKey(ref), queryFn: () => prStack(ref), staleTime: 30_000, refetchOnWindowFocus: true });
}

/** The description, reviewers, checks and conversation, loaded once the overview is opened. */
export function usePrOverview(ref: PrRef, enabled: boolean) {
  const prOverview = useRpc(prOverviewRpc);
  return useScreenQuery({
    queryKey: overviewKey(ref),
    queryFn: () => prOverview(ref),
    enabled,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    // GitHub works out whether a pull request can be merged in the background; ask again a few times.
    refetchInterval: (query) => {
      const merge = query.state.data?.merge;
      return merge?.state === "OPEN" && merge.mergeStateStatus === "UNKNOWN" && query.state.dataUpdateCount < 6 ? 3_000 : false;
    },
  });
}

/** Read the same immutable, per-revision cache as the visible diff. */
export function useVoicePatch() {
  const client = useQueryClient();
  const patch = useRpc(filePatchRpc);
  return useCallback((ref: PrRef, headSha: string, path: string) => client.fetchQuery({
    queryKey: patchKey(ref, headSha, path), queryFn: () => patch({ ...ref, headSha, path }),
    staleTime: Infinity, retry: false,
  }), [client, patch]);
}

export function useFilePatch(ref: PrRef, headSha: string, path: string | null, enabled: boolean) {
  const filePatch = useRpc(filePatchRpc);
  return useScreenQuery({
    queryKey: patchKey(ref, headSha, path),
    queryFn: () => filePatch({ ...ref, headSha, path: path ?? "" }),
    enabled: enabled && path !== null,
    // A head commit never changes its diff.
    staleTime: Infinity,
  });
}

/**
 * Loads a pull request into the cache before the user opens it: its detail, comments, overview and
 * pre-review, and the diff of its first file. Resolves once all of it is in. Anything still fresh
 * in the cache is not asked for again. A stack's neighbors are loaded this way, so moving through
 * the stack shows each page at once.
 */
export function usePrefetchPr() {
  const client = useQueryClient();
  const detail = useRpc(prDetailRpc);
  const threads = useRpc(prThreadsRpc);
  const overview = useRpc(prOverviewRpc);
  const prereview = useRpc(prereviewStatusRpc);
  const patch = useRpc(filePatchRpc);
  return useCallback(
    async (ref: PrRef) => {
      const loaded = await client.fetchQuery({ queryKey: detailKey(ref), queryFn: () => detail(ref), staleTime: 30_000 }).catch(() => null);
      const first = loaded?.files?.find((file) => file.hasPatch);
      await Promise.allSettled([
        client.prefetchQuery({ queryKey: threadsKey(ref), queryFn: () => threads(ref), staleTime: 15_000 }),
        client.prefetchQuery({ queryKey: overviewKey(ref), queryFn: () => overview(ref), staleTime: 30_000 }),
        client.prefetchQuery({ queryKey: prereviewKey(ref), queryFn: () => prereview(ref), staleTime: 10_000 }),
        ...(loaded && first
          ? [
              client.prefetchQuery({
                queryKey: patchKey(ref, loaded.headSha, first.path),
                queryFn: () => patch({ ...ref, headSha: loaded.headSha, path: first.path }),
                staleTime: Infinity,
              }),
            ]
          : []),
      ]);
    },
    [client, detail, threads, overview, prereview, patch],
  );
}

/** The whole new file, loaded only once the user expands lines around a hunk. */
export function useFileText(ref: PrRef, headSha: string, path: string, enabled: boolean) {
  const fileText = useRpc(fileTextRpc);
  return useScreenQuery({
    queryKey: ["text", ref.host, ref.owner, ref.repo, ref.number, headSha, path],
    queryFn: () => fileText({ ...ref, headSha, path }),
    enabled,
    staleTime: Infinity,
  });
}

/**
 * Asks the daemon to skip its cache and read GitHub again, then puts the answer in the cache that
 * the screens read.
 */
export function useHardRefresh() {
  const listPrs = useRpc(listPrsRpc);
  const prDetail = useRpc(prDetailRpc);
  const client = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const run = useCallback(async (work: () => Promise<void>) => {
    setRefreshing(true);
    try {
      await work();
    } finally {
      setRefreshing(false);
    }
  }, []);
  const refreshList = useCallback(
    () => run(async () => void client.setQueryData(listKey, await listPrs({ refresh: true }))),
    [client, listPrs, run],
  );
  const refreshDetail = useCallback(
    (ref: PrRef) =>
      run(async () => {
        client.setQueryData(detailKey(ref), await prDetail({ ...ref, refresh: true }));
        await client.invalidateQueries({ queryKey: threadsKey(ref) });
        await client.invalidateQueries({ queryKey: overviewKey(ref) });
        await client.invalidateQueries({ queryKey: prereviewKey(ref) });
      }),
    [client, prDetail, run],
  );
  return { refreshing, refreshList, refreshDetail };
}

/**
 * Viewed, line comments, replies and submitting, for the head commit the user is looking at. Errors show as
 * toasts. When new commits arrived, the detail is loaded again so the user sees the new diff.
 */
export function useReviewActions(ref: PrRef, headSha: string) {
  const client = useQueryClient();
  const toast = useToast();
  const setViewedCall = useRpc(setViewedRpc);
  const addCommentCall = useRpc(addCommentRpc);
  const editCommentCall = useRpc(editCommentRpc);
  const deleteCommentCall = useRpc(deleteCommentRpc);
  const replyCall = useRpc(replyRpc);
  const resolveCall = useRpc(resolveThreadRpc);
  const commentCall = useRpc(postCommentRpc);
  const submitCall = useRpc(submitReviewRpc);
  const mergeCall = useRpc(mergePrRpc);

  const fail = (error: unknown) => {
    const message = errorText(error);
    toast.error(message);
    if (message.includes(HEAD_MOVED_MESSAGE)) void client.invalidateQueries({ queryKey: detailKey(ref) });
  };
  const refreshThreads = () => client.invalidateQueries({ queryKey: threadsKey(ref) });

  const viewed = useMutation({
    mutationFn: (input: { path: string; viewed: boolean }) => setViewedCall({ ...ref, headSha, ...input }),
    // The check moves at once; a failure puts it back by loading the detail again.
    onMutate: ({ path, viewed: value }) => {
      client.setQueryData<PrDetail>(detailKey(ref), (detail) =>
        detail
          ? {
              ...detail,
              files: detail.files.map((file) => (file.path === path ? { ...file, viewedState: value ? "VIEWED" : "UNVIEWED" } : file)),
            }
          : detail,
      );
    },
    onError: (error) => {
      fail(error);
      void client.invalidateQueries({ queryKey: detailKey(ref) });
    },
  });

  const addComment = useMutation({
    mutationFn: (input: { path: string; line: number; side: "LEFT" | "RIGHT"; startLine?: number; startSide?: "LEFT" | "RIGHT"; body: string }) =>
      addCommentCall({ ...ref, headSha, ...input }),
    onSuccess: refreshThreads,
    onError: fail,
  });

  const reply = useMutation({
    mutationFn: (input: { threadId: string; body: string; mode: "review" | "now" }) => replyCall({ ...ref, headSha, ...input }),
    onSuccess: ({ pending }, { mode }) => {
      void refreshThreads();
      if (mode === "review" && pending) return;
      if (mode === "review") toast.error("返信が送信前のレビューに入らず、そのまま公開されました。GitHub で確かめてください。");
      else toast.show(pending ? "返信は送信前のレビューに入りました" : "返信を送信しました", { variant: "success" });
      // GitHub shows a reply sent on its own as a review, in the conversation and in the list.
      void client.invalidateQueries({ queryKey: overviewKey(ref) });
      void client.invalidateQueries({ queryKey: listKey });
    },
    onError: fail,
  });

  // Resolving a thread, or unresolving it, which everyone sees at once. The overview counts the
  // unresolved threads, so it is read again too.
  const resolve = useMutation({
    mutationFn: (input: { threadId: string; resolved: boolean }) => resolveCall({ ...ref, ...input }),
    // The thread shows its new state at once, with the button to undo it; a failure loads the
    // threads again. Whoever may resolve a thread may unresolve it, until GitHub says otherwise.
    onMutate: ({ threadId, resolved }) => {
      client.setQueryData<{ threads: Thread[]; truncated: boolean }>(threadsKey(ref), (data) =>
        data
          ? {
              ...data,
              threads: data.threads.map((thread) =>
                thread.id === threadId ? { ...thread, resolved, canResolve: thread.canResolve || !resolved, canUnresolve: thread.canUnresolve || resolved } : thread,
              ),
            }
          : data,
      );
    },
    onSuccess: () => {
      void refreshThreads();
      void client.invalidateQueries({ queryKey: overviewKey(ref) });
    },
    onError: (error) => {
      fail(error);
      void refreshThreads();
    },
  });

  // A comment on the conversation, which GitHub publishes at once.
  const comment = useMutation({
    mutationFn: (input: { body: string }) => commentCall({ ...ref, ...input }),
    onSuccess: () => {
      toast.show("コメントしました", { variant: "success" });
      void client.invalidateQueries({ queryKey: overviewKey(ref) });
    },
    onError: fail,
  });

  const editComment = useMutation({
    mutationFn: (input: { commentId: string; body: string }) => editCommentCall({ ...ref, ...input }),
    onSuccess: refreshThreads,
    onError: fail,
  });

  const deleteComment = useMutation({
    mutationFn: (commentId: string) => deleteCommentCall({ ...ref, commentId }),
    onSuccess: refreshThreads,
    onError: fail,
  });

  const submit = useMutation({
    mutationFn: (input: { event: ReviewEvent; body: string; expectedComments: number }) => submitCall({ ...ref, headSha, ...input }),
    onSuccess: () => {
      toast.show("レビューを送信しました", { variant: "success" });
      void refreshThreads();
      void client.invalidateQueries({ queryKey: detailKey(ref) });
      void client.invalidateQueries({ queryKey: overviewKey(ref) });
      void client.invalidateQueries({ queryKey: listKey });
    },
    onError: fail,
  });

  const merge = useMutation({
    mutationFn: (method: MergeMethod) => mergeCall({ ...ref, headSha, method }),
    onSuccess: () => {
      toast.show("マージしました", { variant: "success" });
      void refreshThreads();
      void client.invalidateQueries({ queryKey: detailKey(ref) });
      void client.invalidateQueries({ queryKey: overviewKey(ref) });
      void client.invalidateQueries({ queryKey: listKey });
    },
    // Whatever happened on GitHub, the overview shows it again.
    onError: (error) => {
      fail(error);
      void client.invalidateQueries({ queryKey: overviewKey(ref) });
    },
  });

  return { viewed, addComment, reply, resolve, comment, editComment, deleteComment, submit, merge };
}

export type ReviewActions = ReturnType<typeof useReviewActions>;

/** The pre-review of a pull request. While its agent works, it is read again every few seconds. */
export function usePrereview(ref: PrRef) {
  const status = useRpc(prereviewStatusRpc);
  return useScreenQuery({
    queryKey: prereviewKey(ref),
    queryFn: () => status(ref),
    staleTime: 10_000,
    refetchOnWindowFocus: true,
    // Often while the agent works. Now and then while it waits: the user may ask it to go on from its
    // conversation, and it may hand its review over again.
    refetchInterval: (query) => {
      const run = query.state.data?.run;
      // One may start on its own while the pull request is open.
      if (run === null) return query.state.data?.cloned ? 30_000 : false;
      if (run?.agentStatus === "running" || run?.agentStatus === "initializing") return 5_000;
      // A resting agent (closed) is watched too: a message from the chat opens it again, and its next
      // review should show. Reading its state does not wake it.
      return run?.agentStatus === "idle" || run?.agentStatus === "closed" ? 15_000 : false;
    },
  });
}

export function usePrereviewActions(ref: PrRef) {
  const client = useQueryClient();
  const toast = useToast();
  const startCall = useRpc(prereviewStartRpc);
  const startStackCall = useRpc(prereviewStackStartRpc);
  const archiveCall = useRpc(prereviewArchiveRpc);
  const askCall = useRpc(prereviewAskRpc);
  const rereviewCall = useRpc(prereviewRereviewRpc);
  const refresh = () => client.invalidateQueries({ queryKey: prereviewKey(ref) });
  // A stack pre-review shows in the pane of each of its layers, which may be loaded already.
  const refreshLayers = () => client.invalidateQueries({ queryKey: ["prereview", ref.host, ref.owner, ref.repo] });
  const start = useMutation({
    mutationFn: (input: { headSha: string; provider: string; effort?: PrereviewEffort }) => startCall({ ...ref, ...input }),
    onSuccess: () => {
      toast.show("事前レビューを始めました", { variant: "success" });
      void refresh();
    },
    onError: (error) => {
      toast.error(errorText(error));
      void refresh();
    },
  });
  const startStack = useMutation({
    mutationFn: (input: { headSha: string; provider: string; effort?: PrereviewEffort; numbers: number[] }) => startStackCall({ ...ref, ...input }),
    onSuccess: () => {
      toast.show("Stack の事前レビューを始めました", { variant: "success" });
      void refreshLayers();
    },
    onError: (error) => {
      toast.error(errorText(error));
      void refreshLayers();
      // The layers may have changed on GitHub; the pane works them out again from a fresh stack.
      void client.invalidateQueries({ queryKey: stackKey(ref) });
    },
  });
  const archive = useMutation({
    mutationFn: () => archiveCall(ref),
    onSuccess: () => void refreshLayers(),
    onError: (error) => {
      toast.error(errorText(error));
      void refreshLayers();
    },
  });
  const ask = useMutation({
    mutationFn: (input: { headSha: string; provider: string; effort?: PrereviewEffort; text: string }) => askCall({ ...ref, ...input }),
    onSuccess: () => void refresh(),
    onError: (error) => {
      toast.error(errorText(error));
      void refresh();
    },
  });
  const rereview = useMutation({
    mutationFn: (input: { headSha: string; provider: string; effort?: PrereviewEffort }) => rereviewCall({ ...ref, ...input }),
    onSuccess: ({ continued }) => {
      toast.show(continued ? "前のエージェントが、新しいコミットを続けて見直しています" : "新しいエージェントで、新しいコミットをレビューし直しています", {
        variant: "success",
      });
      void refresh();
    },
    onError: (error) => {
      toast.error(errorText(error));
      void refresh();
    },
  });
  return { start, startStack, archive, ask, rereview };
}

/**
 * The models a pre-review can run on now, the default first, as the daemon reads them from Paseo.
 * While they load, or when the daemon cannot say, the newest models the plugin knows of.
 */
export function usePrereviewModels(): readonly PrereviewModel[] {
  const list = useRpc(prereviewModelsRpc);
  const query = useScreenQuery({ queryKey: ["prereview-models"], queryFn: () => list({}), staleTime: 5 * 60_000, retry: false });
  return query.data && query.data.models.length > 0 ? query.data.models : FALLBACK_PREREVIEW_MODELS;
}

/** What the pre-reviews that start on their own did lately, and the repositories they may start in. */
export function useAutoStatus() {
  const status = useRpc(autoStatusRpc);
  return useScreenQuery({ queryKey: ["auto-status"], queryFn: () => status({}), refetchInterval: 15_000 });
}
