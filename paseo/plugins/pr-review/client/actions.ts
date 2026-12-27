/**
 * Keyboard actions of the plugin. Each screen answers its own keys through a scope, so J moves in
 * the PR list on the list and between files on a pull request. The user can change every key in
 * Settings → Shortcuts.
 *
 * Keys without Cmd, Ctrl or Alt do nothing while the user types in a text field, so a letter key
 * never fires while a comment is being written.
 */

export const SCOPES = {
  /** Every screen has it while it is in front (front.ts); no key is bound to it. */
  screen: "pr-screen",
  list: "pr-list",
  review: "pr-review",
  submit: "pr-review-submit",
  merge: "pr-merge",
  preview: "pr-image-preview",
} as const;

export type ActionSpec = {
  /** Lowercase letters, digits and dots only, such as "list.next"; the app refuses anything else. */
  id: string;
  title: string;
  combo: string;
  scope?: string;
  /** More keys for the same action. Each has its own id, under which Settings keeps the user's keys. */
  extra?: readonly { id: string; combo: string }[];
};

export const ACTIONS = {
  openList: { id: "prs.open", title: "PR 一覧を開く", combo: "Cmd+Shift+I" },

  listNext: { id: "list.next", title: "PR 一覧：次の PR", combo: "J", scope: SCOPES.list },
  listPrevious: { id: "list.previous", title: "PR 一覧：前の PR", combo: "K", scope: SCOPES.list },
  listOpen: {
    id: "list.open",
    title: "PR 一覧：PR を開く",
    combo: "O",
    scope: SCOPES.list,
    extra: [{ id: "list.open.enter", combo: "Enter" }],
  },
  listGitHub: { id: "list.github", title: "PR 一覧：GitHub で開く", combo: "G", scope: SCOPES.list },
  listRefresh: { id: "list.refresh", title: "PR 一覧：再取得", combo: "R", scope: SCOPES.list },

  fileNext: { id: "file.next", title: "PR：次のファイル（概要では下にスクロール）", combo: "J", scope: SCOPES.review },
  filePrevious: { id: "file.previous", title: "PR：前のファイル（概要では上にスクロール）", combo: "K", scope: SCOPES.review },
  fileUnviewed: { id: "file.unviewed", title: "PR：次の未チェックのファイル", combo: "N", scope: SCOPES.review },
  fileViewed: { id: "file.viewed", title: "PR：Viewed を切り替える", combo: "V", scope: SCOPES.review },
  fileFilter: { id: "file.filter", title: "PR：ファイルを絞り込む", combo: "/", scope: SCOPES.review },
  fileOnlyUnviewed: { id: "filter.unviewed", title: "PR：未チェックのファイルだけにする（切り替え）", combo: "U", scope: SCOPES.review },
  fileGitHub: { id: "file.github", title: "PR：ファイルを GitHub で開く", combo: "G", scope: SCOPES.review },
  // The keys a browser such as Arc or Chrome copies the page's address with. The extra-shortcuts
  // plugin goes back to the chat on them, in a workspace only; on this screen, which is no
  // workspace, keys bound to an active scope are tried first anyway.
  copyLink: { id: "link.copy", title: "PR：リンクをコピー", combo: "Cmd+Shift+C", scope: SCOPES.review },
  reviewRefresh: { id: "review.refresh", title: "PR：再取得", combo: "R", scope: SCOPES.review },
  // The arrows scroll the view on screen and never leave the file, beside J and K, which go to
  // the next file (and scroll the overview by a larger part).
  scrollDown: { id: "view.scroll.down", title: "PR：少し下にスクロール", combo: "ArrowDown", scope: SCOPES.review },
  scrollUp: { id: "view.scroll.up", title: "PR：少し上にスクロール", combo: "ArrowUp", scope: SCOPES.review },
  pageDown: { id: "view.page.down", title: "PR：半画面下にスクロール", combo: "Shift+ArrowDown", scope: SCOPES.review },
  pageUp: { id: "view.page.up", title: "PR：半画面上にスクロール", combo: "Shift+ArrowUp", scope: SCOPES.review },
  reviewSubmit: { id: "review.submit", title: "PR：レビューを送信", combo: "S", scope: SCOPES.review },
  reviewSubmitApprove: { id: "review.approve", title: "PR：承認を選んでレビューの送信ダイアログを開く", combo: "Shift+S", scope: SCOPES.review },
  reviewBack: { id: "review.back", title: "PR：PR 一覧に戻る", combo: "B", scope: SCOPES.review },
  // Opens the merge dialog; only Cmd+Enter in the dialog merges.
  reviewMerge: { id: "review.merge", title: "PR：マージのダイアログを開く", combo: "M", scope: SCOPES.review },
  viewToggle: { id: "view.toggle", title: "PR：ファイルごとの表示とすべての表示を切り替える", combo: "A", scope: SCOPES.review },
  viewOverview: { id: "view.overview", title: "PR：概要と差分を切り替える", combo: "O", scope: SCOPES.review },
  prereviewPane: { id: "view.prereview", title: "PR：事前レビューの欄を開く・閉じる", combo: "P", scope: SCOPES.review },
  // Shift+J and Shift+K move through a stack the way J and K move through the list: the list shows
  // a stack from its first layer down, so J goes to the next layer and K to the one before.
  stackNext: { id: "stack.next", title: "PR：Stack の次の PR に移る", combo: "Shift+J", scope: SCOPES.review },
  stackPrevious: { id: "stack.previous", title: "PR：Stack の前の PR に移る", combo: "Shift+K", scope: SCOPES.review },

  // Mod+Enter only inside the dialog, so Enter in a comment box never opens or sends a review.
  reviewSend: { id: "review.send", title: "レビューの送信を確定する", combo: "Mod+Enter", scope: SCOPES.submit },
  // Picking how a review goes is one step, sending it (Mod+Enter) another, so an approval never
  // leaves on one slip of the keys. Alt with the letter of the choice: Comment, Approve, Request.
  reviewKindComment: { id: "review.kind.comment", title: "送り方を「コメントだけ」にする", combo: "Alt+C", scope: SCOPES.submit },
  reviewKindApprove: { id: "review.kind.approve", title: "送り方を「承認」にする", combo: "Alt+A", scope: SCOPES.submit },
  reviewKindChanges: { id: "review.kind.changes", title: "送り方を「変更を依頼」にする", combo: "Alt+R", scope: SCOPES.submit },
  // Only inside the merge dialog, which shows what will be merged and how.
  mergeRun: { id: "merge.run", title: "マージを確定する", combo: "Mod+Enter", scope: SCOPES.merge },
  // Esc closes it too, as the window over the screen takes it.
  previewClose: { id: "preview.close", title: "画像のプレビューを閉じる", combo: "X", scope: SCOPES.preview },
} satisfies Record<string, ActionSpec>;
