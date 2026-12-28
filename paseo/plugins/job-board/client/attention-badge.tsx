import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { countStates } from "./board-data";
import { useBoard, useToday } from "./use-board";

/** Badges under a workspace in the sidebar when its jobs wait on the user's decision or look. */
export function AttentionBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const counts = countStates(useBoard(workspaceId).jobs, useToday());
  const needsYou = counts["needs-you"];
  const toCheck = counts["to-check"];
  if (needsYou === 0 && toCheck === 0) return null;
  return (
    <>
      {needsYou > 0 ? <WorkspaceRowBadge icon="CircleHelp" label={`判断待ち ${needsYou}`} tone="warning" /> : null}
      {toCheck > 0 ? <WorkspaceRowBadge icon="Eye" label={`確認待ち ${toCheck}`} tone="info" /> : null}
    </>
  );
}
