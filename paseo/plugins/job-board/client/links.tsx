import { openExternalUrl, useAgent, useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { memo, useMemo, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { workspaceRepoRpc, type Link } from "../shared/board";
import { linkTarget, pullRequestOf, webLink, type LinkTarget, type PullRequestRef } from "../shared/links";
import { prReviewDoor } from "./pr-review";
import { noteParts } from "./safe-text";

type Theme = PluginWorkspacePanelProps["theme"];
/** Paseo's navigation, which apps older than it do not pass. */
export type Navigation = PluginWorkspacePanelProps["navigation"];

/** Opens a web page in the browser. An address the board does not open does nothing. */
export function openWeb(url: string): void {
  const address = webLink(url);
  if (address) void openExternalUrl(address).catch(() => undefined);
}

/**
 * Opens a pull request in the PR Review plugin, through the door it opens for the other plugins
 * here, or on GitHub when it opens none or refuses the pull request. `onLeave` runs once the pull
 * request opens in Paseo, as a view over the page may need to close; on GitHub, the view stays.
 */
export function openPullRequest(ref: PullRequestRef, url: string, onLeave?: () => void): void {
  const door = prReviewDoor();
  if (door) {
    try {
      door.openPullRequest(ref);
      onLeave?.();
      return;
    } catch {
      // A door that refuses leaves GitHub.
    }
  }
  openWeb(url);
}

/** Opens a web address: a pull request in the PR Review plugin when it can, anything else in the browser. */
export function openAddress(url: string, onLeave?: () => void): void {
  const pull = pullRequestOf(url);
  if (pull) openPullRequest(pull, url, onLeave);
  else openWeb(url);
}

/** A link of a job, with where it leads, when this app can open it; `pull` for a pull request on GitHub. */
export type OpenableLink = { name: string; target: LinkTarget; pull: PullRequestRef | null };

/**
 * The links of a job that this app can open: web pages always, agents and workspaces only where
 * the app passes its navigation.
 */
export function openableLinks(links: readonly Link[] | undefined, navigation: Navigation): OpenableLink[] {
  return (links ?? []).flatMap((link) => {
    const target = linkTarget(link.url);
    if (!target || (target.kind !== "web" && !navigation)) return [];
    return [{ name: link.name, target, pull: target.kind === "web" ? pullRequestOf(target.url) : null }];
  });
}

/** The link the key opens: the first pull request, or the first link of a job without one. */
export const mainLink = (links: readonly OpenableLink[]): OpenableLink | undefined => links.find((link) => link.pull) ?? links[0];

/**
 * Opens a link: a pull request in the PR Review plugin, another page in the browser, an agent or a
 * workspace in Paseo. `onLeave` runs before Paseo shows something else, as a view over the page may
 * need to close.
 */
export function openLink(link: OpenableLink, navigation: Navigation, onLeave?: () => void): void {
  const { target } = link;
  if (target.kind === "web") {
    if (link.pull) openPullRequest(link.pull, target.url, onLeave);
    else openWeb(target.url);
    return;
  }
  onLeave?.();
  if (target.kind === "agent") navigation?.openAgent({ agentId: target.id });
  else navigation?.openWorkspace({ workspaceId: target.id });
}

/**
 * Opens the chat of a job's agent, or the job's workspace where the app does not know the agent.
 * Undefined where the app passes no navigation, or the workspace is not told.
 */
export function useChat(agentId: string | undefined, workspaceId: string | undefined, navigation: Navigation): (() => void) | undefined {
  const known = Boolean(useAgent(workspaceId && agentId ? agentId : "", (agent) => agent.status));
  if (!navigation || !workspaceId) return undefined;
  return () => (known && agentId ? navigation.openAgent({ agentId }) : navigation.openWorkspace({ workspaceId }));
}

const linkIcon = (link: OpenableLink) =>
  link.pull ? "GitPullRequest" : link.target.kind === "web" ? "ExternalLink" : link.target.kind === "agent" ? "Bot" : "FolderGit2";

/** What a link's target says beside its name: the web site, or what in Paseo it opens. */
export function targetLabel(link: OpenableLink): string {
  const { target } = link;
  if (target.kind === "web") return link.pull && prReviewDoor() ? "PR レビュー" : target.host;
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
            onPress={() => openAddress(part.url ?? "")}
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
          accessibilityLabel={`${link.name}（${targetLabel(link)}）を開く`}
          onPress={() => openLink(link, navigation)}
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
          <Icon name={linkIcon(link)} size={12} color={theme.colors.foregroundMuted} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: small }}>
            {link.name}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/**
 * A job's links as rows of the detail view, each with where it leads beside its name. A pull request
 * that opens in the PR Review plugin keeps a button to its page on GitHub. `onLeave` closes the view
 * before Paseo shows something else.
 */
export function LinkRows({
  links,
  navigation,
  theme,
  onLeave,
}: {
  links: readonly OpenableLink[];
  navigation: Navigation;
  theme: Theme;
  onLeave?: () => void;
}) {
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  const inPaseo = prReviewDoor() !== null;
  return (
    <View style={{ gap: 4 }}>
      {links.map((link, index) => (
        <Pressable
          key={index}
          accessibilityRole="link"
          accessibilityLabel={`${link.name}（${targetLabel(link)}）を開く`}
          onPress={() => openLink(link, navigation, onLeave)}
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
          <Icon name={linkIcon(link)} size={16} color={theme.colors.foregroundMuted} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: base }}>
            {link.name}
          </Text>
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, textAlign: "right", color: theme.colors.foregroundMuted, fontSize: small }}>
            {targetLabel(link)}
          </Text>
          {link.pull && inPaseo && link.target.kind === "web" ? (
            <GitHubButton url={link.target.url} name={link.name} theme={theme} />
          ) : null}
        </Pressable>
      ))}
    </View>
  );
}

/** Opens a pull request's page on GitHub, beside the row that opens it in the PR Review plugin. */
function GitHubButton({ url, name, theme }: { url: string; name: string; theme: Theme }) {
  const small = theme.fontSize?.sm ?? 12;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${name}を GitHub で開く`}
      onPress={() => openWeb(url)}
      hitSlop={4}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border,
      }}
    >
      <Icon name="ExternalLink" size={12} color={theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>GitHub</Text>
    </Pressable>
  );
}
