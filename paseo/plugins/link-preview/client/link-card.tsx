import { openExternalUrl, useRpc, type PluginChatFooterItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { linkPreviewRpc, type DocsPreview, type GitHubPreview, type PagePreview } from "../shared/contracts";
import { linkKindOf, type LinkKind } from "../shared/links";
import { placeOf, type Place } from "./place";
import { appOrigin, hideTooltips, pointerUi, rectOf, scrollerAbove, watchHover, watchLinks } from "./web";

type Theme = PluginChatFooterItemProps["theme"];

/**
 * The pointer rests on a link this long before its page is read, so passing over links reads none.
 * Shorter than Paseo waits before it shows a link's address (400 ms), which a card hides.
 */
const SHOW_AFTER_MS = 350;
/** And may leave it this long, on its way into the card, before the card goes. */
const HIDE_AFTER_MS = 300;

const MONOSPACE = Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" });

/** A link the pointer rests on, its card kind, and where the card goes. */
type Placed = Place & { href: string; kind: LinkKind };

/** What a card shows: a page read, or a link not read because opening it may do something. */
type Shown = DocsPreview | PagePreview | GitHubPreview | { kind: "risky"; host: string; url: string };

const GITHUB_PAGES: Record<GitHubPreview["page"], { icon: string; label: string }> = {
  repo: { icon: "FolderGit2", label: "リポジトリ" },
  commit: { icon: "GitCommitHorizontal", label: "コミット" },
  file: { icon: "FileCode", label: "ファイル" },
  folder: { icon: "Folder", label: "フォルダ" },
  run: { icon: "CirclePlay", label: "Actions" },
  discussion: { icon: "MessagesSquare", label: "Discussion" },
};

const STATES = {
  good: { icon: "CircleCheck", color: "statusSuccess" },
  bad: { icon: "CircleX", color: "statusDanger" },
  busy: { icon: "CircleDashed", color: "statusWarning" },
  quiet: { icon: "CircleSlash", color: "foregroundMuted" },
} as const;

/**
 * Sits at the bottom of each chat and, on the desktop, shows a card for a link while the pointer
 * rests on it: a page of Paseo's docs with the section linked, what is on a page of an enterprise's
 * own GitHub, or any other page with the title and description it gives for previews. The card shows
 * once the page is read; a page that cannot be read shows none, and Paseo's own tooltip stays. Links
 * to GitHub pull requests and issues are left to pr-review.
 * The chat draws its replies itself, so the links are watched on the page rather than drawn here.
 * Draws nothing on phones, which have no pointer to rest.
 */
export function LinkPreview({ theme }: PluginChatFooterItemProps) {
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
    const origin = appOrigin();
    const stop = watchLinks(root, {
      match: (href) => linkKindOf(href, origin) !== null,
      onEnter: (href, link) => {
        clearShow();
        clearHide();
        showTimer.current = setTimeout(() => {
          const kind = linkKindOf(href, origin);
          const item = rectOf(anchor.current);
          const view = rectOf(root);
          if (!kind || !item || !view) return;
          setPlaced({ href, kind, ...placeOf(link, item, view, kind.kind === "github" && kind.code) });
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

  const preview = useRpc(linkPreviewRpc);
  const href = placed?.href ?? null;
  const risky = placed?.kind.kind === "risky" ? placed.kind : null;
  const query = useQuery({
    queryKey: ["link-preview", href],
    queryFn: () => preview({ href: href ?? "" }),
    enabled: href !== null && risky === null,
    // What is on GitHub moves on, such as a run of its Actions; other pages hardly change.
    staleTime: placed?.kind.kind === "github" ? 60_000 : 10 * 60_000,
    retry: false,
  });
  const shown: Shown | null = placed === null ? null : risky ? { kind: "risky", host: risky.host, url: placed.href } : (query.data ?? null);

  // Paseo shows the address over a link whose text is not its address, right where the card's button
  // is; the card says more, so the address is hidden while the card shows.
  const visible = shown !== null;
  useEffect(() => (visible ? hideTooltips() : undefined), [visible]);

  if (!pointerUi) return null;
  return (
    <View ref={anchor} pointerEvents="box-none" style={{ height: 0, zIndex: 50 }}>
      {placed && shown ? (
        <Card theme={theme} placed={placed} onHoverIn={clearHide} onHoverOut={hideSoon}>
          <CardBody theme={theme} shown={shown} onOpen={() => setPlaced(null)} />
        </Card>
      ) : null}
    </View>
  );
}

function Card({ theme, placed, onHoverIn, onHoverOut, children }: { theme: Theme; placed: Placed; onHoverIn: () => void; onHoverOut: () => void; children: ReactNode }) {
  // Watched on the page: as a Pressable, the card would count as left once the pointer is on its
  // button, and go before the button could be pressed.
  const card = useRef<View>(null);
  useEffect(() => watchHover(card.current, onHoverIn, onHoverOut), [onHoverIn, onHoverOut]);
  return (
    <View
      ref={card}
      style={{
        position: "absolute",
        left: placed.left,
        ...(placed.top !== undefined ? { top: placed.top } : { bottom: placed.bottom }),
        width: placed.width,
        // With less room than it needs, the code or the text shrinks (`flexShrink`), not the rest.
        maxHeight: placed.maxHeight,
        overflow: "hidden",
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
      {children}
    </View>
  );
}

function CardBody({ theme, shown, onOpen }: { theme: Theme; shown: Shown; onOpen: () => void }) {
  const small = theme.fontSize?.sm ?? 12;
  const muted = { flexShrink: 0, color: theme.colors.foregroundMuted, fontSize: small };
  const titleStyle = { flexShrink: 0, color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14, fontWeight: "600" as const };
  const open = <OpenButton theme={theme} url={shown.url} onOpen={onOpen} />;

  if (shown.kind === "risky") {
    return (
      <>
        <Header theme={theme} icon="ShieldAlert" text={shown.host} />
        <Text style={{ color: theme.colors.foreground, fontSize: small, lineHeight: small * 1.55 }}>
          開くとログインや配信停止などが起きる形のリンクか、鍵のような値を含むリンクなので、中身を読みに行きません。
        </Text>
      </>
    );
  }
  if (shown.kind === "paseo-docs") {
    return (
      <>
        <Header theme={theme} icon="BookOpen" text="Paseo のドキュメント" />
        <Text style={titleStyle} numberOfLines={2}>
          {shown.title}
        </Text>
        {shown.missing ? <Text style={muted}>{`「#${shown.missing}」の節が見つからなかったので、ページの最初を出しています。`}</Text> : null}
        {shown.section ? <Section theme={theme} text={shown.section} /> : null}
        {shown.excerpt ? <Excerpt theme={theme} text={shown.excerpt} /> : null}
        {open}
      </>
    );
  }
  if (shown.kind === "github") {
    const { icon, label } = GITHUB_PAGES[shown.page];
    return (
      <>
        <Header theme={theme} icon={icon} text={`${label} · ${shown.place}`} />
        <Text style={titleStyle} numberOfLines={2}>
          {shown.title}
        </Text>
        <Facts theme={theme} state={shown.state} facts={shown.facts} />
        {shown.section ? <Section theme={theme} text={shown.section} /> : null}
        {shown.description ? <Excerpt theme={theme} text={shown.description} /> : null}
        {shown.code ? <CodeLines theme={theme} code={shown.code} /> : null}
        {open}
      </>
    );
  }
  // The host is shown as read, whatever the page calls itself.
  const site = shown.siteName && shown.siteName.toLowerCase() !== shown.host.toLowerCase() ? `${shown.host} · ${shown.siteName}` : shown.host;
  return (
    <>
      <Header theme={theme} icon="Globe" text={site} />
      <Text style={titleStyle} numberOfLines={2}>
        {shown.title}
      </Text>
      {shown.description ? (
        <Text style={{ flexShrink: 1, minHeight: 0, color: theme.colors.foreground, fontSize: small, lineHeight: small * 1.55 }} numberOfLines={4}>
          {shown.description}
        </Text>
      ) : null}
      {open}
    </>
  );
}

function Header({ theme, icon, text }: { theme: Theme; icon: string; text: string }) {
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Icon name={icon} size={small} color={theme.colors.foregroundMuted} />
      <Text style={{ flexShrink: 1, color: theme.colors.foregroundMuted, fontSize: small }} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

/** The heading a link points at. */
function Section({ theme, text }: { theme: Theme; text: string }) {
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Icon name="Hash" size={small} color={theme.colors.accent} />
      <Text style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: small, fontWeight: "600" }} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

/** How something on GitHub stands, and who made it, when and how large. */
function Facts({ theme, state, facts }: { theme: Theme; state: GitHubPreview["state"]; facts: string[] }) {
  const small = theme.fontSize?.sm ?? 12;
  const mark = state ? STATES[state.tone] : null;
  if (!mark && facts.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2 }}>
      {state && mark ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Icon name={mark.icon} size={small} color={theme.colors[mark.color]} />
          <Text style={{ color: theme.colors[mark.color], fontSize: small, fontWeight: "600" }}>{state.label}</Text>
        </View>
      ) : null}
      <Text style={{ flexShrink: 1, color: theme.colors.foregroundMuted, fontSize: small }}>{facts.join(" · ")}</Text>
    </View>
  );
}

/** Lines of a file with their numbers. The ones linked are marked, and the ones around them set back. */
function CodeLines({ theme, code }: { theme: Theme; code: NonNullable<GitHubPreview["code"]> }) {
  const size = (theme.fontSize?.sm ?? 12) - 1;
  const text = { fontFamily: MONOSPACE, fontSize: size, lineHeight: size * 1.5 };
  const numbers = String(code.first + code.lines.length - 1).length;
  return (
    <View style={{ flexShrink: 1, paddingVertical: 6, borderRadius: 6, backgroundColor: theme.colors.surface2, overflow: "hidden" }}>
      {code.lines.map((line, index) => {
        const number = code.first + index;
        const linked = code.linked !== null && number >= code.linked[0] && number <= code.linked[1];
        return (
          <View key={number} style={{ flexDirection: "row", gap: 10, paddingLeft: 6, paddingRight: 8, borderLeftWidth: 2, borderLeftColor: linked ? theme.colors.accent : "transparent" }}>
            <Text style={{ ...text, minWidth: numbers * size * 0.62, textAlign: "right", color: theme.colors.foregroundMuted }}>{number}</Text>
            {/* Text on one line drops its indentation unless the spaces are ones that hold. */}
            <Text style={{ ...text, flex: 1, color: linked || !code.linked ? theme.colors.foreground : theme.colors.foregroundMuted }} numberOfLines={1}>
              {line.replace(/ /g, "\u00a0") || "\u00a0"}
            </Text>
          </View>
        );
      })}
      {code.rest > 0 ? <Text style={{ paddingLeft: 8, paddingTop: 2, color: theme.colors.foregroundMuted, fontSize: size }}>{`ほか ${code.rest} 行`}</Text> : null}
    </View>
  );
}

function OpenButton({ theme, url, onOpen }: { theme: Theme; url: string; onOpen: () => void }) {
  const small = theme.fontSize?.sm ?? 12;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="ブラウザで開く"
      onPress={() => {
        onOpen();
        void openExternalUrl(url).catch(() => undefined);
      }}
      hitSlop={4}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start" }}
    >
      <Icon name="ExternalLink" size={small} color={theme.colors.accent} />
      <Text style={{ color: theme.colors.foreground, fontSize: small, fontWeight: "600" }}>ブラウザで開く</Text>
    </Pressable>
  );
}

/** The start of a section, with its `code` spans set in a monospace font. */
function Excerpt({ theme, text }: { theme: Theme; text: string }) {
  const small = theme.fontSize?.sm ?? 12;
  return (
    <Text style={{ flexShrink: 1, minHeight: 0, color: theme.colors.foreground, fontSize: small, lineHeight: small * 1.55 }} numberOfLines={5}>
      {text.split("`").map((part, index) =>
        index % 2 === 1 ? (
          <Text key={index} style={{ fontFamily: MONOSPACE, fontSize: small - 1, backgroundColor: theme.colors.surface2 }}>
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  );
}
