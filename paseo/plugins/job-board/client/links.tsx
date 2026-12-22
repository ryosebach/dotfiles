import { openExternalUrl, useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { memo, useMemo, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { workspaceRepoRpc, type Link } from "../shared/board";
import { linkTarget, webLink, type LinkTarget } from "../shared/links";
import { noteParts } from "./safe-text";

type Theme = PluginWorkspacePanelProps["theme"];
/** Paseo's navigation, which apps older than it do not pass. */
export type Navigation = PluginWorkspacePanelProps["navigation"];

/** Opens a web page in the browser. An address the board does not open does nothing. */
export function openWeb(url: string): void {
  const address = webLink(url);
  if (address) void openExternalUrl(address).catch(() => undefined);
}

/** A link of a job, with where it leads, when this app can open it. */
export type OpenableLink = { name: string; target: LinkTarget };

/**
 * The links of a job that this app can open: web pages always, agents and workspaces only where
 * the app passes its navigation.
 */
export function openableLinks(links: readonly Link[] | undefined, navigation: Navigation): OpenableLink[] {
  return (links ?? []).flatMap((link) => {
    const target = linkTarget(link.url);
    if (!target || (target.kind !== "web" && !navigation)) return [];
    return [{ name: link.name, target }];
  });
}

export function openLink(target: LinkTarget, navigation: Navigation): void {
  if (target.kind === "web") openWeb(target.url);
  else if (target.kind === "agent") navigation?.openAgent({ agentId: target.id });
  else navigation?.openWorkspace({ workspaceId: target.id });
}

const LINK_ICONS: Record<LinkTarget["kind"], string> = { web: "ExternalLink", agent: "Bot", workspace: "FolderGit2" };

/** What a link's target says beside its name: the web site, or what in Paseo it opens. */
export function targetLabel(target: LinkTarget): string {
  if (target.kind === "web") return target.host;
  return target.kind === "agent" ? "エージェント" : "ワークスペース";
}

/**
 * The GitHub repository of the workspace's checkout, for `#123`. The daemon reads it from git, so
 * it is asked only when some text on the board has a `#` and a digit.
 */
export function useRepo(workspaceId: string, needed: boolean): string | null {
  const fetchRepo = useRpc(workspaceRepoRpc);
  const query = useQuery({
    queryKey: ["job-board", "repo", workspaceId],
    queryFn: async () => (await fetchRepo({ workspaceId })).repo,
    enabled: needed && workspaceId !== "",
    staleTime: 5 * 60_000,
  });
  return query.data ?? null;
}

/** A note, with its web addresses and references to GitHub pressable. */
export const NoteText = memo(function NoteText({
  note,
  repo,
  color,
  linkColor,
  fontSize,
  numberOfLines,
}: {
  note: string;
  repo: string | null;
  color: string;
  linkColor: string;
  fontSize: number;
  numberOfLines?: number;
}) {
  const parts = useMemo(() => noteParts(note, repo), [note, repo]);
  return (
    <Text style={{ color, fontSize, lineHeight: fontSize + 6 }} numberOfLines={numberOfLines}>
      {parts.map((part, index) =>
        part.url ? (
          <Text
            key={index}
            accessibilityRole="link"
            onPress={() => openWeb(part.url ?? "")}
            style={{ color: linkColor, textDecorationLine: "underline" }}
          >
            {part.text}
          </Text>
        ) : (
          <Text key={index}>{part.text}</Text>
        ),
      )}
    </Text>
  );
});

/** A job's links as small buttons that wrap, drawn under its card. */
export function LinkPills({
  links,
  navigation,
  theme,
  borderColor,
  before,
}: {
  links: readonly OpenableLink[];
  navigation: Navigation;
  theme: Theme;
  borderColor: string;
  /** A button put first in the row, such as the reply button, wrapping with the links. */
  before?: ReactNode;
}) {
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {before}
      {links.map((link, index) => (
        <Pressable
          key={index}
          accessibilityRole="link"
          accessibilityLabel={`${link.name}（${targetLabel(link.target)}）を開く`}
          onPress={() => openLink(link.target, navigation)}
          hitSlop={4}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            maxWidth: "100%",
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: 999,
            borderWidth: 1,
            borderColor,
            backgroundColor: theme.colors.surface0,
          }}
        >
          <Icon name={LINK_ICONS[link.target.kind]} size={12} color={theme.colors.foregroundMuted} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: small }}>
            {link.name}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** A job's links as rows of the detail view, each with where it leads beside its name. */
export function LinkRows({ links, navigation, theme }: { links: readonly OpenableLink[]; navigation: Navigation; theme: Theme }) {
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View style={{ gap: 4 }}>
      {links.map((link, index) => (
        <Pressable
          key={index}
          accessibilityRole="link"
          accessibilityLabel={`${link.name}（${targetLabel(link.target)}）を開く`}
          onPress={() => openLink(link.target, navigation)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
          }}
        >
          <Icon name={LINK_ICONS[link.target.kind]} size={16} color={theme.colors.foregroundMuted} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: base }}>
            {link.name}
          </Text>
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, textAlign: "right", color: theme.colors.foregroundMuted, fontSize: small }}>
            {targetLabel(link.target)}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
