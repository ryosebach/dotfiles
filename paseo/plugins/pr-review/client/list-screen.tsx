import { useActionHandler, useActionScope, type PluginScreenProps } from "@getpaseo/plugin/client";
import { FlatList, Icon, Loading, Shortcut } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View, type FlatList as NativeFlatList } from "react-native";
import type { PrList, PrSummary } from "../shared/contracts";
import { GITHUB_HOST, prKey, prName, prParams, repoKey, repoName } from "../shared/hosts";
import { ACTIONS, SCOPES } from "./actions";
import { InFront, useIsInFront } from "./front";
import { checksBadge, reviewBadge, timeAgo } from "./labels";
import { useLastViewed } from "./last-viewed";
import { focusRingColor } from "./palette";
import { Badge, Button, Message, errorText, openOnGitHub, type Theme } from "./parts";
import { useHardRefresh, usePrList } from "./queries";
import { withStacks, type StackPlace } from "./stacks";

const SECTIONS: { key: "reviewRequested" | "reviewedByMe" | "mine"; title: string; empty: string }[] = [
  { key: "reviewRequested", title: "レビュー依頼", empty: "レビューを依頼されている PR はありません。" },
  { key: "reviewedByMe", title: "レビューした PR", empty: "レビューしたあと、まだ開いている PR はありません。" },
  { key: "mine", title: "自分の PR", empty: "開いている自分の PR はありません。" },
];

type Item =
  | { type: "header"; key: string; title: string; count: number }
  | { type: "empty"; key: string; text: string }
  | { type: "pr"; key: string; pr: PrSummary; repo: string; position: number; stack: StackPlace | null };

/** The sections as one list, so a keyboard cursor can move through every pull request in order. */
function toItems(list: PrList): Item[] {
  const items: Item[] = [];
  let position = 0;
  // A repository can be on two hosts at once, as before the user's clone follows a move. Only then
  // does a row say which host its pull request is on.
  const all = SECTIONS.flatMap((section) => list[section.key]);
  const onTwoHosts = (pr: PrSummary) => all.some((other) => other.host !== pr.host && repoKey({ ...other, host: pr.host }) === repoKey(pr));
  for (const section of SECTIONS) {
    const prs = list[section.key];
    items.push({ type: "header", key: `h:${section.key}`, title: section.title, count: prs.length });
    if (prs.length === 0) items.push({ type: "empty", key: `e:${section.key}`, text: section.empty });
    // A stack's pull requests sit together, from the bottom layer up, in the order to review them.
    for (const { pr, stack } of withStacks(prs)) {
      const repo = onTwoHosts(pr) ? repoName(pr) : `${pr.owner}/${pr.repo}`;
      items.push({ type: "pr", key: `${section.key}:${prName(pr)}`, pr, repo, position, stack });
      position += 1;
    }
  }
  return items;
}

/** Open pull requests that ask for the user's review, that the user reviewed, and that the user opened. */
export function PrListScreen(props: PluginScreenProps) {
  const inFront = useIsInFront();
  return (
    <InFront.Provider value={inFront}>
      <PrSections {...props} />
    </InFront.Provider>
  );
}

function PrSections({ theme, layout, openScreen }: PluginScreenProps) {
  const list = usePrList();
  const { refreshing, refreshList } = useHardRefresh();
  const items = useMemo(() => (list.data ? toItems(list.data) : []), [list.data]);
  const prItems = useMemo(() => items.filter((item): item is Extract<Item, { type: "pr" }> => item.type === "pr"), [items]);
  const [cursor, setCursor] = useState(0);
  const listRef = useRef<NativeFlatList<Item>>(null);
  // Only a key press, or coming back from a pull request, scrolls the list; opening it leaves it at the top.
  const movedByKey = useRef(false);
  const padding = layout.compact ? 12 : 20;

  // Enter on a row that still has focus from a click can press the row as well as run the key, so
  // a second open right after the first is dropped.
  const lastOpen = useRef(0);
  const open = useCallback(
    (pr: PrSummary) => {
      const now = Date.now();
      if (now - lastOpen.current < 500) return;
      lastOpen.current = now;
      openScreen({ screenId: "pr", params: prParams(pr) });
    },
    [openScreen],
  );
  const refresh = useCallback(() => void refreshList().catch(() => undefined), [refreshList]);

  // Back from a pull request, the cursor is on it (the one opened, or the one a stack step went
  // to), scrolled into view. Once per pull request viewed, so J and K move freely afterwards; it
  // waits for the list to load, and lets a pull request that is not in the list go.
  const viewed = useLastViewed();
  const placed = useRef<string | null>(null);
  useEffect(() => {
    if (!viewed || placed.current === viewed || prItems.length === 0) return;
    placed.current = viewed;
    const index = prItems.findIndex((item) => prKey(item.pr) === viewed);
    if (index < 0) return;
    movedByKey.current = true;
    setCursor(index);
  }, [viewed, prItems]);

  // Keep the cursor on a pull request when the list changes size.
  const current = prItems.length === 0 ? null : prItems[Math.min(cursor, prItems.length - 1)];
  useEffect(() => {
    if (!current || !movedByKey.current) return;
    movedByKey.current = false;
    const index = items.indexOf(current);
    if (index >= 0) listRef.current?.scrollToIndex({ index, viewPosition: 0.4, animated: true });
  }, [current, items]);

  const scope = useActionScope(SCOPES.list);
  const move = (step: number) => {
    movedByKey.current = true;
    setCursor((value) => Math.max(0, Math.min(prItems.length - 1, Math.min(value, prItems.length - 1) + step)));
  };
  useActionHandler(ACTIONS.listNext.id, () => move(1), { scope });
  useActionHandler(ACTIONS.listPrevious.id, () => move(-1), { scope });
  useActionHandler(ACTIONS.listOpen.id, () => (current ? open(current.pr) : undefined), { scope });
  useActionHandler(ACTIONS.listGitHub.id, () => (current ? openOnGitHub(current.pr.url) : undefined), { scope });
  useActionHandler(ACTIONS.listRefresh.id, refresh, { scope });

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: padding, paddingTop: padding, paddingBottom: 8 }}>
        <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>
          {list.data ? `${timeAgo(list.data.fetchedAt)}に取得。新しいレビュー依頼は 2 分ごとに確認します。` : ""}
          {list.data?.movedAway ? `GitHub Enterprise に移行したリポジトリの、${GITHUB_HOST} 側の PR ${list.data.movedAway} 件は出していません。` : ""}
        </Text>
        <Button
          theme={theme}
          icon="RefreshCw"
          label={refreshing ? "取得中" : "再取得"}
          disabled={refreshing}
          shortcut={ACTIONS.listRefresh.id}
          onPress={refresh}
        />
      </View>
      {(list.data?.unreachable ?? []).map(({ host, reason }) => (
        <Message key={host} theme={theme} text={`${host} の PR は取得できなかったので、この一覧にありません。${reason}`} />
      ))}
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <Message theme={theme} text={`PR を取得できませんでした。${errorText(list.error)}`} />
      ) : (
        <FlatList
          ref={listRef}
          data={items}
          extraData={current}
          keyExtractor={(item) => item.key}
          contentContainerStyle={{ paddingHorizontal: padding, paddingBottom: padding, gap: 6 }}
          onScrollToIndexFailed={({ index, averageItemLength }) =>
            listRef.current?.scrollToOffset({ offset: Math.max(0, averageItemLength * index - 120), animated: true })
          }
          ListFooterComponent={<KeyHelp theme={theme} />}
          renderItem={({ item }) => {
            if (item.type === "header") {
              return (
                <Text style={{ marginTop: 14, color: theme.colors.foreground, fontSize: theme.fontSize?.lg ?? 16, fontWeight: "700" }}>
                  {item.title}
                  <Text style={{ color: theme.colors.foregroundMuted, fontWeight: "400" }}>{`  ${item.count}`}</Text>
                </Text>
              );
            }
            if (item.type === "empty") {
              return <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 }}>{item.text}</Text>;
            }
            return (
              <PrRow
                theme={theme}
                pr={item.pr}
                repo={item.repo}
                stack={item.stack}
                focused={current === item}
                onOpen={(pr) => {
                  setCursor(item.position);
                  open(pr);
                }}
              />
            );
          }}
        />
      )}
    </View>
  );
}

function KeyHelp({ theme }: { theme: Theme }) {
  const style = { color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 };
  const entry = (action: string, label: string) => (
    <View key={action} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Shortcut action={action} />
      <Text style={style}>{label}</Text>
    </View>
  );
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 14, marginTop: 16 }}>
      {entry(ACTIONS.listNext.id, "次")}
      {entry(ACTIONS.listPrevious.id, "前")}
      {entry(ACTIONS.listOpen.id, "開く（Enter でも）")}
      {entry(ACTIONS.listGitHub.id, "GitHub で開く")}
      {entry(ACTIONS.openList.id, "どこからでもこの一覧を開く")}
    </View>
  );
}

/**
 * The line that joins the rows of one stack, bottom layer first, with a dot at each row. It
 * reaches into the gap between rows, so a stack reads as one piece.
 */
function StackRail({ theme, stack }: { theme: Theme; stack: StackPlace }) {
  const color = focusRingColor(theme.colors);
  return (
    <View style={{ width: 18, alignItems: "center" }}>
      <View style={{ flex: 1, width: 2, marginTop: -3, backgroundColor: stack.first ? "transparent" : color }} />
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
      <View style={{ flex: 1, width: 2, marginBottom: -3, backgroundColor: stack.last ? "transparent" : color }} />
    </View>
  );
}

const PrRow = memo(function PrRow({
  theme,
  pr,
  repo,
  stack,
  focused,
  onOpen,
}: {
  theme: Theme;
  pr: PrSummary;
  /** The repository's name, with the host when it is on two. */
  repo: string;
  stack: StackPlace | null;
  focused: boolean;
  onOpen: (pr: PrSummary) => void;
}) {
  const small = theme.fontSize?.sm ?? 12;
  const checks = checksBadge(pr.checks);
  const review = reviewBadge(pr.reviewDecision);
  return (
    <View style={{ flexDirection: "row", alignItems: "stretch" }}>
      {stack ? <StackRail theme={theme} stack={stack} /> : null}
      <View
        style={{
          flex: 1,
          flexDirection: "row",
          alignItems: "stretch",
          borderWidth: 1,
          borderColor: focused ? theme.colors.accent : theme.colors.border,
          borderRadius: 10,
          overflow: "hidden",
          backgroundColor: focused ? theme.colors.surface2 : theme.colors.surface1,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${pr.repo} #${pr.number} ${pr.title} を開く`}
          accessibilityState={{ selected: focused }}
          onPress={() => onOpen(pr)}
          style={({ pressed }) => ({ flex: 1, gap: 4, paddingVertical: 10, paddingHorizontal: 12, opacity: pressed ? 0.7 : 1 })}
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>
            {`${repo} #${pr.number}`}
            {pr.author ? `  ${pr.author}` : ""}
            {pr.updatedAt ? `  ${timeAgo(pr.updatedAt)}に更新` : ""}
          </Text>
          <Text style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14, fontWeight: "600" }}>{pr.title}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 2 }}>
            {stack ? <Badge theme={theme} spec={{ tone: "muted", icon: "Layers", label: `Stack ${stack.position}/${stack.size}` }} /> : null}
            {pr.isDraft ? <Badge theme={theme} spec={{ tone: "muted", icon: "PencilLine", label: "下書き" }} /> : null}
            {checks ? <Badge theme={theme} spec={checks} /> : null}
            {review ? <Badge theme={theme} spec={review} /> : null}
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>
              <Text style={{ color: theme.colors.statusSuccess }}>{`+${pr.additions}`}</Text>
              {"  "}
              <Text style={{ color: theme.colors.statusDanger }}>{`−${pr.deletions}`}</Text>
              {`  ${pr.changedFiles} ファイル`}
            </Text>
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel="GitHub で開く"
          onPress={() => openOnGitHub(pr.url)}
          hitSlop={6}
          style={({ pressed }) => ({ justifyContent: "center", paddingHorizontal: 12, opacity: pressed ? 0.6 : 1 })}
        >
          <Icon name="ExternalLink" size={16} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
    </View>
  );
});
