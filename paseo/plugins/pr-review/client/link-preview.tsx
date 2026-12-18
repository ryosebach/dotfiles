import { useRpc, type PluginChatFooterItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { linkPreviewRpc, type LinkPreview, type PrRef } from "../shared/contracts";
import { numberLinkOf } from "../shared/github-links";
import { checksBadge, issueStateBadge, prStateBadge, reviewBadge, timeAgo, type BadgeSpec } from "./labels";
import { Badge, errorText, openOnGitHub, type Theme } from "./parts";
import { pointerUi, rectOf, scrollerAbove, watchHover, watchLinks } from "./web";

const CARD_WIDTH = 360;
/** The pointer rests on a link this long before its card shows, so passing over links shows none. */
const SHOW_AFTER_MS = 350;
/** And may leave it this long, on its way into the card, before the card goes. */
const HIDE_AFTER_MS = 300;
/** About how tall a card is: it shows above its link when the chat shows this much room there. */
const CARD_ROOM = 200;
/** Space between a link and its card. */
const GAP = 6;
/**
 * Space above a link whose text is not its address, such as `#123`: Paseo shows the address there
 * itself, over the bottom of a card that comes closer, where the card's buttons are.
 */
const GAP_BELOW_ADDRESS = 36;

/** Where a card is, against the bottom of the chat, where this item sits. */
type Placed = { ref: PrRef; left: number; top?: number; bottom?: number };

/** Whether a link shows its own address, so Paseo shows no address over it. */
const showsAddress = (text: string, href: string) => {
  const shown = text.trim();
  return shown === href || shown === href.replace(/^https?:\/\//, "");
};

/**
 * Sits at the bottom of each chat and, on the desktop, shows a card for a link to a pull request or
 * an issue while the pointer rests on it, `#123` included: its state, and for a pull request its
 * checks, review and size, with buttons to open it in this plugin's screen or on GitHub. The chat
 * draws its replies itself, so the links are watched on the page rather than drawn here. Draws
 * nothing on phones, which have no pointer to rest.
 */
export function PrLinkPreview({ theme, openScreen }: PluginChatFooterItemProps) {
  const anchor = useRef<View>(null);
  const [placed, setPlaced] = useState<Placed | null>(null);
  const showTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearShow = () => {
    if (showTimer.current) clearTimeout(showTimer.current);
    showTimer.current = null;
  };
  // The card keeps these, so they stay the same from one draw to the next.
  const clearHide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = null;
  }, []);
  const hideSoon = useCallback(() => {
    clearHide();
    hideTimer.current = setTimeout(() => setPlaced(null), HIDE_AFTER_MS);
  }, [clearHide]);

  useEffect(() => {
    if (!pointerUi) return undefined;
    const root = scrollerAbove(anchor.current);
    if (!root) return undefined;
    const stop = watchLinks(root, {
      match: (href) => numberLinkOf(href) !== null,
      onEnter: (href, link, text) => {
        clearShow();
        clearHide();
        showTimer.current = setTimeout(() => {
          const ref = numberLinkOf(href);
          const base = rectOf(anchor.current);
          const view = rectOf(root);
          if (!ref || !base || !view) return;
          // Over the link when the chat shows room for the card there, under it otherwise. The
          // latest replies sit low in the chat, where the turn's status row and the composer are
          // drawn after this item and would cover a card that reaches them.
          const left = Math.max(0, Math.min(link.left - base.left, base.right - base.left - CARD_WIDTH));
          const gapAbove = showsAddress(text, href) ? GAP : GAP_BELOW_ADDRESS;
          setPlaced(
            link.top - view.top >= CARD_ROOM + gapAbove
              ? { ref, left, bottom: base.top - link.top + gapAbove }
              : { ref, left, top: link.bottom - base.top + GAP },
          );
        }, SHOW_AFTER_MS);
      },
      onLeave: () => {
        clearShow();
        hideSoon();
      },
      // The card would no longer be next to its link.
      onScroll: () => {
        clearShow();
        clearHide();
        setPlaced(null);
      },
    });
    return () => {
      stop();
      clearShow();
      clearHide();
    };
  }, [clearHide, hideSoon]);

  if (!pointerUi) return null;
  return (
    <View ref={anchor} pointerEvents="box-none" style={{ height: 0, zIndex: 50 }}>
      {placed ? (
        <PreviewCard
          theme={theme}
          placed={placed}
          onHoverIn={clearHide}
          onHoverOut={hideSoon}
          onOpen={() => {
            setPlaced(null);
            openScreen({ screenId: "pr", params: { owner: placed.ref.owner, repo: placed.ref.repo, number: String(placed.ref.number) } });
          }}
        />
      ) : null}
    </View>
  );
}

/** The badges and the line of facts a card shows. */
function describe(item: LinkPreview): { kind: string; badges: BadgeSpec[]; facts: string[] } {
  const updated = `更新 ${timeAgo(item.updatedAt)}`;
  if (item.kind === "issue") {
    const labels = item.labels.slice(0, 3).map((label): BadgeSpec => ({ tone: "muted", icon: "Tag", label }));
    return { kind: "Issue", badges: [issueStateBadge(item.state, item.stateReason), ...labels], facts: [item.author ?? "", `コメント ${item.comments}`, updated] };
  }
  const badges = [prStateBadge(item.state, item.isDraft), checksBadge(item.checks), reviewBadge(item.reviewDecision)].filter((badge) => badge !== null);
  return { kind: "PR", badges, facts: [item.author ?? "", `+${item.additions} −${item.deletions}`, `${item.changedFiles} ファイル`, updated] };
}

function PreviewCard({
  theme,
  placed,
  onHoverIn,
  onHoverOut,
  onOpen,
}: {
  theme: Theme;
  placed: Placed;
  onHoverIn: () => void;
  onHoverOut: () => void;
  onOpen: () => void;
}) {
  const { ref } = placed;
  const preview = useRpc(linkPreviewRpc);
  const query = useQuery({
    queryKey: ["link-preview", ref.owner.toLowerCase(), ref.repo.toLowerCase(), ref.number],
    queryFn: () => preview(ref),
    staleTime: 60_000,
    retry: false,
  });
  const small = theme.fontSize?.sm ?? 12;
  const muted = { color: theme.colors.foregroundMuted, fontSize: small };
  const item = query.data;
  const shown = item ? describe(item) : null;
  // Watched on the page: as a Pressable, the card would count as left once the pointer is on one of
  // its buttons, and go before the button could be pressed.
  const card = useRef<View>(null);
  useEffect(() => watchHover(card.current, onHoverIn, onHoverOut), [onHoverIn, onHoverOut]);

  return (
    <View
      ref={card}
      accessibilityLabel={`${ref.repo} #${ref.number} のプレビュー`}
      style={{
        position: "absolute",
        left: placed.left,
        ...(placed.top !== undefined ? { top: placed.top } : { bottom: placed.bottom }),
        width: CARD_WIDTH,
        gap: 8,
        padding: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        shadowColor: "#000",
        shadowOpacity: 0.25,
        shadowRadius: 12,
        shadowOffset: { width: 0, height: 4 },
      }}
    >
      <Text style={muted}>{`${ref.owner}/${ref.repo} #${ref.number}${shown ? ` · ${shown.kind}` : ""}`}</Text>
      {item && shown ? (
        <>
          <Text style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14, fontWeight: "600" }} numberOfLines={2}>
            {item.title}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {shown.badges.map((badge) => (
              <Badge key={`${badge.icon}:${badge.label}`} theme={theme} spec={badge} />
            ))}
          </View>
          <Text style={muted}>{shown.facts.filter(Boolean).join(" · ")}</Text>
          <View style={{ flexDirection: "row", gap: 14 }}>
            {item.kind === "pr" ? <CardLink theme={theme} icon="PanelsTopLeft" label="PR 画面で開く" onPress={onOpen} /> : null}
            <CardLink theme={theme} icon="ExternalLink" label="GitHub で開く" onPress={() => openOnGitHub(item.url)} />
          </View>
        </>
      ) : (
        <Text style={muted}>{query.isError ? `読み込めませんでした：${errorText(query.error)}` : "読み込み中…"}</Text>
      )}
    </View>
  );
}

function CardLink({ theme, icon, label, onPress }: { theme: Theme; icon: string; label: string; onPress: () => void }) {
  const small = theme.fontSize?.sm ?? 12;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={4} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Icon name={icon} size={small} color={theme.colors.accent} />
      <Text style={{ color: theme.colors.foreground, fontSize: small, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}
