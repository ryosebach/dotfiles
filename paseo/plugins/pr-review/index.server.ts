import type { PluginServerContext } from "@getpaseo/plugin/server";
import { sweepSoon } from "./server/cleanup";
import { filePatch, fileText, linkPreview, listPrs, prDetail } from "./server/github";
import { imageBytes } from "./server/images";
import { prOverview } from "./server/overview";
import { prStack } from "./server/stack";
import { archivePrereview, askPrereview, prereviewModels, prereviewStatus, registerPrereview, rereviewPrereview, startPrereview, startStackPrereview } from "./server/prereview";
import { addComment, deleteComment, editComment, mergePr, postComment, prThreads, replyToThread, setThreadResolved, setViewed, submitReview } from "./server/review";
import {
  addCommentRpc,
  deleteCommentRpc,
  editCommentRpc,
  filePatchRpc,
  fileTextRpc,
  imageBytesRpc,
  linkPreviewRpc,
  listPrsRpc,
  mergePrRpc,
  postCommentRpc,
  prDetailRpc,
  prOverviewRpc,
  prStackRpc,
  prThreadsRpc,
  prereviewArchiveRpc,
  prereviewAskRpc,
  prereviewModelsRpc,
  prereviewRereviewRpc,
  prereviewStackStartRpc,
  prereviewStartRpc,
  prereviewStatusRpc,
  replyRpc,
  resolveThreadRpc,
  setViewedRpc,
  submitReviewRpc,
} from "./shared/contracts";

/**
 * Talks to GitHub through the `gh` CLI of the daemon machine, with the account it is logged in to.
 * Line comments and replies go to the user's pending review, which only the user sees until it is
 * submitted; only `pr.review.submit`, `pr.merge`, a reply sent `now`, `pr.comment.post` and
 * `pr.thread.resolve` change what others see, and only when the user asks.
 */
export default function contribute(server: PluginServerContext) {
  registerPrereview(server);
  // The list and a pull request's pane are where pre-reviews that are done with get swept up.
  server.handle(listPrsRpc, ({ refresh }, { paseo }) => {
    sweepSoon(paseo);
    return listPrs(refresh === true);
  });
  server.handle(prDetailRpc, ({ refresh, ...ref }) => prDetail(ref, refresh === true));
  server.handle(filePatchRpc, ({ headSha, path, ...ref }) => filePatch(ref, headSha, path));
  server.handle(fileTextRpc, ({ headSha, path, ...ref }) => fileText(ref, headSha, path));
  server.handle(prThreadsRpc, (ref) => prThreads(ref));
  server.handle(prOverviewRpc, (ref) => prOverview(ref));
  server.handle(linkPreviewRpc, (ref) => linkPreview(ref));
  server.handle(imageBytesRpc, ({ url }) => imageBytes(url));
  server.handle(prStackRpc, (ref) => prStack(ref));
  server.handle(prereviewModelsRpc, async (_input, { paseo }) => ({ models: await prereviewModels(paseo) }));
  server.handle(prereviewStatusRpc, (ref, { paseo }) => {
    sweepSoon(paseo);
    return prereviewStatus(paseo, ref);
  });
  server.handle(prereviewStartRpc, ({ headSha, provider, effort, ...ref }, { paseo }) => startPrereview(paseo, ref, headSha, provider, null, effort ?? null));
  server.handle(prereviewStackStartRpc, ({ headSha, provider, effort, numbers, ...ref }, { paseo }) =>
    startStackPrereview(paseo, ref, headSha, provider, numbers, effort ?? null),
  );
  server.handle(prereviewAskRpc, ({ headSha, provider, effort, text, ...ref }, { paseo }) => askPrereview(paseo, ref, headSha, provider, text, effort ?? null));
  server.handle(prereviewRereviewRpc, ({ headSha, provider, effort, ...ref }, { paseo }) => rereviewPrereview(paseo, ref, headSha, provider, effort ?? null));
  server.handle(prereviewArchiveRpc, async (ref, { paseo }) => {
    await archivePrereview(paseo, ref);
    return {};
  });
  server.handle(setViewedRpc, async ({ headSha, path, viewed, ...ref }) => {
    await setViewed(ref, headSha, path, viewed);
    return {};
  });
  server.handle(addCommentRpc, async ({ headSha, path, line, side, startLine, startSide, body, ...ref }) => {
    await addComment(ref, headSha, { path, line, side, startLine, startSide, body });
    return {};
  });
  server.handle(replyRpc, ({ headSha, threadId, body, mode, ...ref }) => replyToThread(ref, headSha, threadId, body, mode));
  server.handle(postCommentRpc, ({ body, ...ref }) => postComment(ref, body));
  server.handle(resolveThreadRpc, ({ threadId, resolved, ...ref }) => setThreadResolved(ref, threadId, resolved));
  server.handle(editCommentRpc, async ({ commentId, body, ...ref }) => {
    await editComment(ref, commentId, body);
    return {};
  });
  server.handle(deleteCommentRpc, async ({ commentId, ...ref }) => {
    await deleteComment(ref, commentId);
    return {};
  });
  server.handle(mergePrRpc, async ({ headSha, method, ...ref }, { paseo }) => {
    await mergePr(ref, headSha, method);
    // The merged pull request's pre-review goes now, not at the next sweep.
    sweepSoon(paseo, { now: true });
    return {};
  });
  server.handle(submitReviewRpc, ({ headSha, event, body, expectedComments, ...ref }) =>
    submitReview(ref, headSha, event, body, expectedComments),
  );
  return () => {};
}
