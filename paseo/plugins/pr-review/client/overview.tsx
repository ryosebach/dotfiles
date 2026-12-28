import { commentTag, noteTag } from "./voice-notes";
import { FlatList, Icon, Loading, Markdown, useToast } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View, type FlatList as NativeFlatList } from "react-native";
import type { Check, PrDetail, PrOverview, PrRef, Reviewer, Thread, TimelineItem } from "../shared/contracts";
import { ACTIONS } from "./actions";
import { FALLBACK_DAYS, summarizeActivity } from "./activity";
import { PrCommentBox, QuoteButton, ResolveButton, ThreadReply } from "./composer";
import { conversation, filterCounts, matches, type ConversationEntry, type ConversationFilter } from "./conversation";
import { appendToDraft, prCommentDraft, replyDraft } from "./drafts";
import { checkBadge, checkSummary, reviewerBadge, timeAgo, timelineAction } from "./labels";
import { MarkdownBlocks, MarkdownBody, useMarkdownBlocks } from "./markdown-body";
import { MergeDialog } from "./merge-dialog";
import { MONOSPACE, badgeColors, buttonColors, withAlpha } from "./palette";
import { Avatar, Badge, Button, Message, errorText, openOnGitHub, type Theme } from "./parts";
import { PrereviewPanel } from "./prereview";
import { quoteOf } from "./quote";
import { usePrOverview, usePrStack, type ReviewActions, type usePrereview, type usePrereviewActions } from "./queries";
import { decisionText, readiness, type Readiness } from "./readiness";
import { stepTo, type ScrollControl } from "./scroll";

/** Wide enough for a comfortable line of text; the rest of a wide pane stays empty. */
const MAX_WIDTH = 920;

/** What the review screen's keys do to the overview: J and K scroll it. */
/** J and K scroll the overview by a part of the view, the arrows by a few lines or half of it. */
export type OverviewControl = ScrollControl;

type Item =
  | { type: "merge"; key: string }
  | { type: "prereview"; key: string }
  | { type: "activity"; key: string }
  | { type: "meta"; key: string }
  | { type: "body"; key: string }
  | { type: "conversation"; key: string }
  | { type: "comment"; key: string }
  | { type: "entry"; key: string; entry: ConversationEntry }
  | { type: "older"; key: string };

const FILTERS: { value: ConversationFilter; label: string; empty: string }[] = [
  { value: "all", label: "すべて", empty: "まだコメントはありません。" },
  { value: "unresolved", label: "未解決", empty: "未解決のスレッドはありません。" },
  { value: "mine", label: "自分の", empty: "あなたのコメントはありません。" },
];

/**
 * The pull request as a whole, like GitHub's Overview page: whether it can be merged, what happened
 * lately, the description and the conversation. Merging is the one thing it writes, and only
 * through the merge dialog.
 */
export function OverviewPane({
  theme,
  prRef,
  pr,
  compact,
  threads,
  threadsLoaded,
  threadsTruncated,
  pending,
  actions,
  onOpenFile,
  controlRef,
  prereview,
  prereviewActions,
  inlinePrereview,
  prereviewChat,
  mergeAsked,
  onMergeAsked,
}: {
  theme: Theme;
  prRef: PrRef;
  pr: PrDetail;
  compact: boolean;
  threads: Thread[];
  threadsLoaded: boolean;
  threadsTruncated: boolean;
  /** The user's pending comments, which a merge leaves unsent. */
  pending: number;
  actions: ReviewActions;
  onOpenFile: (path: string) => void;
  controlRef: { current: OverviewControl | null };
  prereview: ReturnType<typeof usePrereview>;
  prereviewActions: ReturnType<typeof usePrereviewActions>;
  /** The pre-review goes in the list, when the screen has no room for its own column. */
  inlinePrereview: boolean;
  prereviewChat: { open: boolean; onOpen: (open: boolean) => void };
  /** M was pressed: open the merge dialog once the overview knows whether it can merge. */
  mergeAsked: boolean;
  onMergeAsked: () => void;
}) {
  const overview = usePrOverview(prRef, true);
  // The same query as the header's stack bar, for the pre-review of several layers.
  const stackQuery = usePrStack(prRef);
  const toast = useToast();
  const [filter, setFilter] = useState<ConversationFilter>("all");
  const commentDraft = prCommentDraft(prRef);
  // Set by "引用して返信", until the comment box has taken the focus.
  const [focusRequest, setFocusRequest] = useState(0);

  const [merging, setMerging] = useState(false);
  const listRef = useRef<NativeFlatList<Item>>(null);
  const entries = useMemo(() => conversation(overview.data?.timeline ?? [], threads), [overview.data, threads]);
  const counts = useMemo(() => filterCounts(entries), [entries]);
  const older = overview.data?.olderOmitted ?? 0;
  const items = useMemo<Item[]>(
    () => [
      { type: "merge", key: "merge" },
      ...(inlinePrereview ? [{ type: "prereview", key: "prereview" } as const] : []),
      { type: "activity", key: "activity" },
      { type: "meta", key: "meta" },
      { type: "body", key: "body" },
      { type: "conversation", key: "conversation" },
      // The box for a comment on the pull request. GitHub has it under the newest comment; here the newest are on top.
      { type: "comment", key: "comment" },
      ...entries.filter((entry) => matches(entry, filter)).map((entry): Item => ({ type: "entry", key: entry.key, entry })),
      // Older comments come last, as the newest are on top.
      ...(older > 0 && filter === "all" ? [{ type: "older", key: "older" } as const] : []),
    ],
    [entries, filter, older, inlinePrereview],
  );
  const data = overview.data;
  const ready = useMemo(() => (data ? readiness(data.merge, data.checks, pr.headSha) : null), [data, pr.headSha]);

  // The keys scroll by a step of the visible height, from where the last key left the list.
  const scrollState = useRef({ offset: 0, height: 0, content: 0 });
  useEffect(() => {
    controlRef.current = {
      scroll: (direction, size) => {
        const state = scrollState.current;
        const offset = stepTo(state, direction, size);
        state.offset = offset;
        // A held arrow key repeats faster than an animation ends, so small steps jump.
        listRef.current?.scrollToOffset({ offset, animated: size !== "line" });
      },
    };
    return () => {
      controlRef.current = null;
    };
  }, [controlRef]);

  useEffect(() => {
    if (!mergeAsked || !data || !ready) return;
    onMergeAsked();
    if (data.merge.state === "OPEN" && ready.canMerge) setMerging(true);
    else toast.show(ready.headline);
  }, [mergeAsked, data, ready, onMergeAsked, toast]);

  if (overview.isPending) return <Loading />;
  // A failed refetch keeps the data it had; only a first load that failed shows the error.
  if (!data || !ready) return <Message theme={theme} text={`概要を取得できませんでした。${errorText(overview.error)}`} />;

  // "引用して返信": the quote goes into the comment box, which takes the focus, as on GitHub.
  const quoteReply = (body: string) => {
    appendToDraft(commentDraft, quoteOf(body));
    setFocusRequest((value) => value + 1);
    const index = items.findIndex((item) => item.type === "comment");
    if (index >= 0) listRef.current?.scrollToIndex({ index, viewPosition: 0, animated: true });
  };
  const showUnresolved = () => {
    setFilter("unresolved");
    const index = items.findIndex((item) => item.type === "conversation");
    if (index >= 0) listRef.current?.scrollToIndex({ index, viewPosition: 0, animated: true });
  };
  const unresolvedText = !threadsLoaded
    ? "読み込み中"
    : `未解決のスレッド ${counts.unresolved} 件${threadsTruncated ? "以上（最初の 100 件のうち）" : ""}`;

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <FlatList
          ref={listRef}
          data={items}
          keyExtractor={(item) => item.key}
          // Rows read these beside the items; a change draws them again.
          extraData={{
            prereview: prereview.data,
            prereviewLoading: prereview.isPending,
            chatOpen: prereviewChat.open,
            starting: prereviewActions.start.isPending,
            startingStack: prereviewActions.startStack.isPending,
            stack: stackQuery.data,
            archiving: prereviewActions.archive.isPending,
            rereviewing: prereviewActions.rereview.isPending,
            ready,
            unresolvedText,
            threads,
          }}
          contentContainerStyle={{ padding: compact ? 12 : 16, gap: 12 }}
          scrollEventThrottle={32}
          onScroll={(event) => {
            scrollState.current.offset = event.nativeEvent.contentOffset.y;
          }}
          onLayout={(event) => {
            scrollState.current.height = event.nativeEvent.layout.height;
          }}
          onContentSizeChange={(_, height) => {
            scrollState.current.content = height;
          }}
          onScrollToIndexFailed={({ index, averageItemLength }) =>
            listRef.current?.scrollToOffset({ offset: Math.max(0, averageItemLength * index), animated: true })
          }
          renderItem={({ item }) => (
            <View style={{ width: "100%", maxWidth: MAX_WIDTH, alignSelf: "center" }}>
              {item.type === "merge" ? (
                <MergeCard
                  theme={theme}
                  data={data}
                  ready={ready}
                  unresolvedText={unresolvedText}
                  hasUnresolved={threadsLoaded && counts.unresolved > 0}
                  onShowUnresolved={showUnresolved}
                  onMerge={() => setMerging(true)}
                />
              ) : null}
              {item.type === "prereview" ? (
                <PrereviewPanel
                  theme={theme}
                  pr={pr}
                  status={prereview.data}
                  loading={prereview.isPending}
                  error={prereview.error}
                  actions={prereviewActions}
                  onOpenFile={onOpenFile}
                  variant="inline"
                  chatOpen={prereviewChat.open}
                  onChatOpen={prereviewChat.onOpen}
                  stack={stackQuery.data?.stack ? { stack: stackQuery.data.stack, position: stackQuery.data.position } : null}
                />
              ) : null}
              {item.type === "activity" ? <ActivityCard theme={theme} data={data} threads={threads} /> : null}
              {item.type === "meta" ? <Meta theme={theme} pr={pr} data={data} /> : null}
              {item.type === "body" ? <Body theme={theme} body={data.body} images={data.bodyImages} /> : null}
              {item.type === "conversation" ? (
                <ConversationHeader
                  theme={theme}
                  filter={filter}
                  counts={counts}
                  shown={items.filter((candidate) => candidate.type === "entry").length}
                  threadsTruncated={threadsTruncated}
                  onFilter={setFilter}
                />
              ) : null}
              {item.type === "comment" ? (
                <PrCommentBox
                  theme={theme}
                  draftKey={commentDraft}
                  actions={actions}
                  focusRequest={focusRequest}
                  onFocusRequestDone={() => setFocusRequest(0)}
                />
              ) : null}
              {item.type === "entry" ? (
                item.entry.kind === "item" ? (
                  <TimelineEntry theme={theme} item={item.entry.item} onQuote={quoteReply} />
                ) : (
                  <ThreadEntry
                    theme={theme}
                    thread={item.entry.thread}
                    at={item.entry.at}
                    onOpenFile={onOpenFile}
                    actions={actions}
                    pendingReview={pending > 0}
                  />
                )
              ) : null}
              {item.type === "older" ? <OlderNote theme={theme} pr={pr} count={older} /> : null}
            </View>
          )}
        />
      </View>
      <MergeDialog
        theme={theme}
        pr={pr}
        merge={data.merge}
        ready={ready}
        pending={pending}
        actions={actions}
        open={merging}
        onClose={() => setMerging(false)}
      />
    </View>
  );
}

/** Whether the pull request can be merged, why not, and the merge button. */
function MergeCard({
  theme,
  data,
  ready,
  unresolvedText,
  hasUnresolved,
  onShowUnresolved,
  onMerge,
}: {
  theme: Theme;
  data: PrOverview;
  ready: Readiness;
  unresolvedText: string;
  hasUnresolved: boolean;
  onShowUnresolved: () => void;
  onMerge: () => void;
}) {
  const small = theme.fontSize?.sm ?? 12;
  const muted = { color: theme.colors.foregroundMuted, fontSize: small };
  return (
    <Card theme={theme}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Icon name={ready.icon} size={18} color={badgeColors(theme.colors, ready.tone).text} />
        <Text style={{ flex: 1, minWidth: 160, color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14, fontWeight: "600" }}>
          {ready.headline}
        </Text>
        {data.merge.state === "OPEN" ? (
          <Button
            theme={theme}
            icon="GitMerge"
            label="マージ"
            active={ready.canMerge}
            disabled={!ready.canMerge}
            shortcut={ACTIONS.reviewMerge.id}
            onPress={onMerge}
          />
        ) : null}
      </View>
      {ready.reasons.length > 0 ? (
        <View style={{ gap: 2, paddingLeft: 26 }}>
          {ready.reasons.map((reason) => (
            <Text key={reason} style={muted}>
              {reason}
            </Text>
          ))}
        </View>
      ) : null}
      <View style={{ gap: 8, marginTop: 4 }}>
        <Field theme={theme} title="レビュー">
          <Text style={{ color: theme.colors.foreground, fontSize: small }}>{decisionText(data.merge.reviewDecision)}</Text>
          {data.reviewers.map((reviewer) => (
            <ReviewerChip key={reviewer.name} theme={theme} reviewer={reviewer} />
          ))}
        </Field>
        <Checks theme={theme} checks={data.checks} truncated={data.checksTruncated} />
        <Field theme={theme} title="コメント">
          <Text style={muted}>{unresolvedText}</Text>
          {hasUnresolved ? (
            <Pressable accessibilityRole="button" onPress={onShowUnresolved} hitSlop={4}>
              <Text style={{ ...muted, textDecorationLine: "underline" }}>未解決を見る</Text>
            </Pressable>
          ) : null}
        </Field>
      </View>
    </Card>
  );
}

function ReviewerChip({ theme, reviewer }: { theme: Theme; reviewer: Reviewer }) {
  const badge = reviewerBadge(reviewer.state);
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Icon name={badge.icon} size={14} color={badgeColors(theme.colors, badge.tone).text} />
      <Text style={{ color: theme.colors.foreground, fontSize: small }}>{reviewer.name}</Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>{badge.label}</Text>
    </View>
  );
}

/** What changed since the user's latest review, in counts, and the newest events. */
function ActivityCard({ theme, data, threads }: { theme: Theme; data: PrOverview; threads: Thread[] }) {
  const summary = useMemo(() => summarizeActivity(data, threads, Date.now()), [data, threads]);
  const small = theme.fontSize?.sm ?? 12;
  const muted = { color: theme.colors.foregroundMuted, fontSize: small };
  const { comments, reviews, requests } = summary.counts;
  const since = summary.since.kind === "review" ? `前回のあなたのレビュー（${timeAgo(summary.since.at)}）から` : `直近 ${FALLBACK_DAYS} 日間`;
  return (
    <Card theme={theme}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: 8 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14, fontWeight: "600" }}>最近の動き</Text>
        <Text style={muted}>{since}</Text>
      </View>
      {summary.changedSinceReview !== null ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon
            name="GitCommitHorizontal"
            size={14}
            color={summary.changedSinceReview ? theme.colors.statusWarning : theme.colors.foregroundMuted}
          />
          <Text style={{ color: summary.changedSinceReview ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: small }}>
            {summary.changedSinceReview ? "前回のレビューのあとに、コードが変わっています" : "前回のレビューのあと、コードは変わっていません"}
            {summary.changedSinceReview && summary.lastPushAt ? `（最後の push は${timeAgo(summary.lastPushAt)}）` : ""}
          </Text>
        </View>
      ) : null}
      <Text style={muted}>
        {comments + reviews + requests === 0
          ? "ほかの人のコメントやレビューはありません"
          : `ほかの人から：コメント ${comments}・レビュー ${reviews}・レビュー依頼 ${requests}`}
        {summary.capped ? "（古いものは数えきれていない可能性があります）" : ""}
      </Text>
      {summary.latest.length > 0 ? (
        <View style={{ gap: 4, marginTop: 2 }}>
          {summary.latest.map((line) => (
            <View key={line.key} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name={line.icon} size={13} color={theme.colors.foregroundMuted} />
              <Text style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: small }}>{line.text}</Text>
              <Text style={muted}>{timeAgo(line.at)}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </Card>
  );
}

function Meta({ theme, pr, data }: { theme: Theme; pr: PrDetail; data: PrOverview }) {
  return (
    <View style={{ gap: 8, paddingHorizontal: 4 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>
        {`${pr.author ?? "不明なユーザー"} が${timeAgo(data.createdAt)}に作成  ·  コミット ${data.commits} 件  ·  ${data.changedFiles} ファイル  `}
        <Text style={{ color: theme.colors.statusSuccess }}>{`+${data.additions}`}</Text>
        {" "}
        <Text style={{ color: theme.colors.statusDanger }}>{`−${data.deletions}`}</Text>
      </Text>
      {data.labels.length > 0 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          {data.labels.map((label) => (
            <LabelChip key={label.name} theme={theme} name={label.name} color={label.color} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** A label on the left and its values, wrapping, on the right. */
function Field({ theme, title, children }: { theme: Theme; title: string; children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
      <Text style={{ width: 72, color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12, lineHeight: 20 }}>{title}</Text>
      <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 14, rowGap: 4, minHeight: 20 }}>
        {children}
      </View>
    </View>
  );
}

function LabelChip({ theme, name, color }: { theme: Theme; name: string; color: string }) {
  const base = /^[0-9a-f]{6}$/i.test(color) ? `#${color}` : theme.colors.foregroundMuted;
  return (
    <View
      style={{
        paddingHorizontal: 8,
        paddingVertical: 1,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: withAlpha(base, 0.6, theme.colors.border),
        backgroundColor: withAlpha(base, 0.18, theme.colors.surface2),
      }}
    >
      <Text style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.sm ?? 12 }}>{name}</Text>
    </View>
  );
}

/** Failing and running checks by name; the rest as counts, until the user asks for all of them. */
function Checks({ theme, checks, truncated }: { theme: Theme; checks: Check[]; truncated: boolean }) {
  const [all, setAll] = useState(false);
  const small = theme.fontSize?.sm ?? 12;
  const notable = checks.filter((check) => check.state === "failure" || check.state === "pending");
  const shown = all ? checks : notable;
  return (
    <Field theme={theme} title="CI">
      {checks.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>なし</Text>
      ) : (
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, lineHeight: 20 }}>
            {checkSummary(checks)}
            {truncated ? "（最初の 100 件）" : ""}
          </Text>
          {shown.map((check, index) => {
            const badge = checkBadge(check.state);
            return (
              <Pressable
                key={`${index}:${check.name}`}
                accessibilityRole="link"
                accessibilityLabel={`${check.name}（${badge.label}）の詳細を開く`}
                disabled={!check.url}
                onPress={() => (check.url ? openOnGitHub(check.url) : undefined)}
                style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 6, opacity: pressed ? 0.6 : 1 })}
              >
                <Icon name={badge.icon} size={14} color={badgeColors(theme.colors, badge.tone).text} />
                <Text style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: small }}>{check.name}</Text>
              </Pressable>
            );
          })}
          {checks.length > notable.length ? (
            <Pressable accessibilityRole="button" onPress={() => setAll((value) => !value)} hitSlop={4}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, textDecorationLine: "underline" }}>
                {all ? "失敗と実行中だけにする" : `すべて表示（${checks.length} 件）`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </Field>
  );
}

function Card({ theme, children, testID }: { theme: Theme; children: ReactNode; testID?: string }) {
  return (
    <View
      testID={testID}
      style={{
        gap: 8,
        padding: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 10,
        backgroundColor: theme.colors.surface1,
      }}
    >
      {children}
    </View>
  );
}

function Body({ theme, body, images }: { theme: Theme; body: string; images: Record<string, string> }) {
  return (
    <Card theme={theme} testID="pr-voice-body">
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>説明</Text>
      <MarkdownBody
        theme={theme}
        text={body}
        images={images}
        empty={<Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.base ?? 14 }}>説明はありません。</Text>}
      />
    </Card>
  );
}

function ConversationHeader({
  theme,
  filter,
  counts,
  shown,
  threadsTruncated,
  onFilter,
}: {
  theme: Theme;
  filter: ConversationFilter;
  counts: Record<ConversationFilter, number>;
  shown: number;
  threadsTruncated: boolean;
  onFilter: (filter: ConversationFilter) => void;
}) {
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ gap: 6, marginTop: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14, fontWeight: "600" }}>会話</Text>
        {FILTERS.map((option) => (
          <FilterChip
            key={option.value}
            theme={theme}
            label={`${option.label} ${counts[option.value]}${option.value !== "all" && threadsTruncated ? "+" : ""}`}
            active={filter === option.value}
            onPress={() => onFilter(option.value)}
          />
        ))}
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>新しい順</Text>
      </View>
      {threadsTruncated ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>行コメントのスレッドは、最初の 100 件だけを出しています。</Text>
      ) : null}
      {shown === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>{FILTERS.find((option) => option.value === filter)?.empty}</Text>
      ) : null}
    </View>
  );
}

function FilterChip({ theme, label, active, onPress }: { theme: Theme; label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => {
        const colors = buttonColors(theme.colors, active, pressed);
        return {
          paddingHorizontal: 10,
          paddingVertical: 2,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: active ? colors.border : theme.colors.border,
          backgroundColor: active ? colors.background : "transparent",
        };
      }}
    >
      <Text style={{ color: active ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>{label}</Text>
    </Pressable>
  );
}

function OlderNote({ theme, pr, count }: { theme: Theme; pr: PrDetail; count: number }) {
  return (
    <Pressable accessibilityRole="link" onPress={() => openOnGitHub(pr.url)} hitSlop={4} style={{ paddingHorizontal: 4 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12, textDecorationLine: "underline" }}>
        {`これより古いコメントとレビュー ${count} 件は GitHub で見られます`}
      </Text>
    </Pressable>
  );
}

/** A line comment thread, with a box to reply to it. Resolved threads start folded, as on GitHub. */
const ThreadEntry = memo(function ThreadEntry({
  theme,
  thread,
  at,
  onOpenFile,
  actions,
  pendingReview,
}: {
  theme: Theme;
  thread: Thread;
  at: string;
  onOpenFile: (path: string) => void;
  actions: ReviewActions;
  pendingReview: boolean;
}) {
  const [open, setOpen] = useState(!thread.resolved);
  const small = theme.fontSize?.sm ?? 12;
  const muted = { color: theme.colors.foregroundMuted, fontSize: small };
  // "引用して返信" puts the quote in the reply field, which then takes the focus.
  const [quoteRequest, setQuoteRequest] = useState(0);
  const quote = (body: string) => {
    appendToDraft(replyDraft(thread.id), quoteOf(body));
    setQuoteRequest((value) => value + 1);
  };
  const place = thread.line === null ? thread.path : `${thread.path}:${thread.startLine !== null && thread.startLine !== thread.line ? `${thread.startLine}-` : ""}${thread.line}`;
  return (
    <Card theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((value) => !value)}
          style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}
        >
          <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
          <Icon name="FileCode" size={14} color={theme.colors.foregroundMuted} />
          <Text style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: small, fontFamily: MONOSPACE }} numberOfLines={1}>
            {place}
          </Text>
          <Text style={muted}>
            {thread.wholeFile ? "ファイル全体  ·  " : ""}
            {thread.resolved ? "解決済み  ·  " : ""}
            {thread.outdated ? "古い差分  ·  " : ""}
            {timeAgo(at)}
          </Text>
        </Pressable>
        <Pressable accessibilityRole="link" onPress={() => onOpenFile(thread.path)} hitSlop={4}>
          <Text style={{ ...muted, textDecorationLine: "underline" }}>差分で見る</Text>
        </Pressable>
      </View>
      {open
        ? thread.comments.map((comment, index) => (
            // Each comment beside its author's avatar, and under a line from the one before, as on GitHub.
            <View
              key={comment.id}
              style={{
                flexDirection: "row",
                gap: 8,
                paddingLeft: 20,
                ...(index > 0 ? { paddingTop: 10, borderTopWidth: 1, borderColor: theme.colors.border } : {}),
              }}
            >
              <Avatar theme={theme} login={comment.author} url={comment.avatarUrl} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", minHeight: 20 }}>
                  <Text style={muted}>
                    <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{comment.author ?? "不明なユーザー"}</Text>
                    {`  ·  ${timeAgo(comment.createdAt)}`}
                  </Text>
                  {/* A reply waiting in the user's pending review; it is edited and deleted in the diff. */}
                  {comment.pending ? <Badge theme={theme} spec={{ tone: "warning", icon: "Lock", label: "送信前" }} /> : null}
                  <View style={{ flex: 1 }} />
                  <QuoteButton theme={theme} onPress={() => quote(comment.body)} />
                </View>
                <View testID={commentTag(thread, comment)}>
                  <ThreadBody theme={theme} body={comment.body} images={comment.images} />
                </View>
              </View>
            </View>
          ))
        : null}
      {open ? (
        <View style={{ paddingLeft: 20, gap: 8 }}>
          <ThreadReply
            theme={theme}
            threadId={thread.id}
            actions={actions}
            pendingReview={pendingReview}
            focusRequest={quoteRequest}
            onFocusRequestDone={() => setQuoteRequest(0)}
          />
          <ResolveButton theme={theme} thread={thread} actions={actions} />
        </View>
      ) : null}
    </Card>
  );
});

function ThreadBody({ theme, body, images }: { theme: Theme; body: string; images: Record<string, string> }) {
  return <MarkdownBody theme={theme} text={body} images={images} empty={<Markdown>（本文なし）</Markdown>} />;
}

/**
 * A comment or a review. "引用して返信" quotes it in the comment box, as GitHub's "Quote reply" does.
 * Comments of bots and comments hidden on GitHub start folded. An approval or a change request with
 * no text of its own takes one quiet line, with nothing to quote.
 */
const TimelineEntry = memo(function TimelineEntry({
  theme,
  item,
  onQuote,
}: {
  theme: Theme;
  item: TimelineItem;
  /** Puts a quote of the text in the comment box. */
  onQuote: (body: string) => void;
}) {
  const blocks = useMarkdownBlocks(item.body);
  const foldable = item.bot || item.hidden;
  const [open, setOpen] = useState(!foldable);
  const small = theme.fontSize?.sm ?? 12;
  const muted = { color: theme.colors.foregroundMuted, fontSize: small };
  const badge = item.kind === "review" ? reviewerBadge(item.reviewState ?? "") : { tone: "muted" as const, icon: "MessageSquare", label: "" };
  const tone = badgeColors(theme.colors, badge.tone).text;
  const author = item.author ?? "不明なユーザー";
  const lineComments = item.kind === "review" && item.lineComments > 0 ? `  ·  行コメント ${item.lineComments} 件` : "";

  if (item.kind === "review" && blocks.length === 0) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 }}>
        <Icon name={badge.icon} size={14} color={tone} />
        <Text style={[muted, { flexShrink: 1 }]}>
          <Text style={{ color: theme.colors.foreground }}>{author}</Text>
          {`${timelineAction(item.kind, item.reviewState)}  ·  ${timeAgo(item.at)}${lineComments}`}
        </Text>
        <OpenLink theme={theme} url={item.url} />
      </View>
    );
  }
  return (
    <Card theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Pressable
          accessibilityRole={foldable ? "button" : undefined}
          accessibilityState={foldable ? { expanded: open } : undefined}
          disabled={!foldable}
          onPress={() => setOpen((value) => !value)}
          style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}
        >
          {foldable ? <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} /> : null}
          <Icon name={badge.icon} size={14} color={tone} />
          <Text style={[muted, { flexShrink: 1 }]}>
            <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{author}</Text>
            {item.bot ? "（bot）" : ""}
            {`${timelineAction(item.kind, item.reviewState)}  ·  ${timeAgo(item.at)}${lineComments}`}
            {item.hidden ? "  ·  GitHub で非表示" : ""}
          </Text>
        </Pressable>
        {blocks.length > 0 ? <QuoteButton theme={theme} onPress={() => onQuote(item.body)} /> : null}
        <OpenLink theme={theme} url={item.url} />
      </View>
      {open ? (
        <View testID={noteTag(item.kind === "review" ? "投稿済みレビュー" : "PR コメント")}>
          <MarkdownBlocks theme={theme} blocks={blocks} images={item.images} empty={<Text style={muted}>（本文なし）</Text>} />
        </View>
      ) : null}
    </Card>
  );
});

function OpenLink({ theme, url }: { theme: Theme; url: string }) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel="GitHub で開く"
      onPress={() => openOnGitHub(url)}
      hitSlop={6}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <Icon name="ExternalLink" size={14} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}
