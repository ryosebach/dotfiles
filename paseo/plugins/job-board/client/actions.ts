/**
 * Keyboard actions of the page of every workspace's jobs and of a job's detail view. The user can
 * change every key in Settings → Shortcuts. J, K, O and Enter do here what they do in the list of
 * the PR Review plugin.
 *
 * Keys without Cmd, Ctrl or Alt do nothing while the user types in a text field, so a letter key
 * never fires while a reply is being written. Enter, Escape and the arrows do come through, and
 * their handlers leave them to the field.
 */

export const SCOPES = {
  /** The page. Paseo turns it off while a dialog is open over it. */
  page: "jobs-page",
  /** The page and the detail view alike: what is done with a job is on the same key in both. */
  job: "jobs-job",
  detail: "jobs-detail",
  /** The days offered for putting a job off, while they are open. */
  days: "jobs-days",
} as const;

export type ActionSpec = {
  /** Lowercase letters, digits and dots only, such as "card.next"; the app refuses anything else. */
  id: string;
  title: string;
  combo: string;
  scope: string;
  /** More keys for the same action. Each has its own id, under which Settings keeps the user's keys. */
  extra?: readonly { id: string; combo: string }[];
};

export const ACTIONS = {
  next: {
    id: "card.next",
    title: "ジョブ一覧：次のカード",
    combo: "J",
    scope: SCOPES.page,
    extra: [{ id: "card.next.arrow", combo: "ArrowDown" }],
  },
  previous: {
    id: "card.previous",
    title: "ジョブ一覧：前のカード",
    combo: "K",
    scope: SCOPES.page,
    extra: [{ id: "card.previous.arrow", combo: "ArrowUp" }],
  },
  right: {
    id: "card.right",
    title: "ジョブ一覧：次の欄（看板では右の列）",
    combo: "L",
    scope: SCOPES.page,
    extra: [{ id: "card.right.arrow", combo: "ArrowRight" }],
  },
  left: {
    id: "card.left",
    title: "ジョブ一覧：前の欄（看板では左の列）",
    combo: "H",
    scope: SCOPES.page,
    extra: [{ id: "card.left.arrow", combo: "ArrowLeft" }],
  },
  open: {
    id: "card.open",
    title: "ジョブ一覧：ジョブを開く",
    combo: "Enter",
    scope: SCOPES.page,
    extra: [{ id: "card.open.letter", combo: "O" }],
  },

  // With the job of the cursor's card, or with the one in the detail view.
  answer: { id: "job.answer", title: "ジョブ：返事を書く", combo: "A", scope: SCOPES.job },
  // As on GitHub's notifications and in Gmail, where E takes what is dealt with off the list.
  done: { id: "job.done", title: "ジョブ：完了にする", combo: "E", scope: SCOPES.job },
  undo: { id: "job.undo", title: "ジョブ：元に戻す", combo: "Z", scope: SCOPES.job },
  later: { id: "job.later", title: "ジョブ：あとでにする日を選ぶ", combo: "S", scope: SCOPES.job },
  link: { id: "job.link", title: "ジョブ：リンクを開く（PR があれば PR）", combo: "P", scope: SCOPES.job },
  chat: { id: "job.chat", title: "ジョブ：担当のエージェントのチャットを開く", combo: "C", scope: SCOPES.job },

  // On the day's list, what the buttons of its cards and of its head do.
  goal: { id: "today.goal", title: "今日：ゴールにする", combo: "G", scope: SCOPES.page },
  quick: { id: "today.quick", title: "今日：サクッと終わるものに入れる", combo: "Q", scope: SCOPES.page },
  agree: { id: "today.agree", title: "今日：AI の案のとおりにする", combo: "Y", scope: SCOPES.page },
  out: { id: "today.out", title: "今日：今日から外す", combo: "X", scope: SCOPES.page },
  raise: { id: "today.raise", title: "今日：1 つ上へ動かす", combo: "Shift+K", scope: SCOPES.page },
  lower: { id: "today.lower", title: "今日：1 つ下へ動かす", combo: "Shift+J", scope: SCOPES.page },
  flow: { id: "today.flow", title: "今日：続けて片付ける", combo: "F", scope: SCOPES.page },
  ask: { id: "today.ask", title: "今日：AI へのひとことの欄に移る", combo: "I", scope: SCOPES.page },

  viewToday: { id: "view.today", title: "ジョブ一覧：「今日」を出す", combo: "1", scope: SCOPES.page },
  viewList: { id: "view.list", title: "ジョブ一覧：「一覧」を出す", combo: "2", scope: SCOPES.page },
  viewBoard: { id: "view.board", title: "ジョブ一覧：「看板」を出す", combo: "3", scope: SCOPES.page },
  more: { id: "view.more", title: "ジョブ一覧：隠れているジョブも出す（切り替え）", combo: "V", scope: SCOPES.page },
  // "?" is typed with Shift, which Paseo matches as well.
  help: { id: "keys.show", title: "ジョブ一覧：キーの一覧を出す", combo: "Shift+?", scope: SCOPES.page },
  leave: { id: "card.leave", title: "ジョブ一覧：日付を選ぶ欄や入力欄から出る", combo: "Escape", scope: SCOPES.page },

  detailNext: { id: "detail.next", title: "ジョブの詳細：次のジョブ", combo: "J", scope: SCOPES.detail },
  detailPrevious: { id: "detail.previous", title: "ジョブの詳細：前のジョブ", combo: "K", scope: SCOPES.detail },
  check: { id: "detail.check", title: "ジョブの詳細：確かめることに、上から印を付ける", combo: "X", scope: SCOPES.detail },
  send: { id: "detail.send", title: "ジョブの詳細：返事を送る", combo: "Mod+Enter", scope: SCOPES.detail },

  // While the days are open, their digits come before the ones that switch the view.
  dayFirst: { id: "day.first", title: "あとでにする日：1 つめ", combo: "1", scope: SCOPES.days },
  daySecond: { id: "day.second", title: "あとでにする日：2 つめ", combo: "2", scope: SCOPES.days },
  dayThird: { id: "day.third", title: "あとでにする日：3 つめ", combo: "3", scope: SCOPES.days },
  dayWritten: { id: "day.written", title: "あとでにする日：日付を書く", combo: "4", scope: SCOPES.days },
} satisfies Record<string, ActionSpec>;
