import type { PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { countStates } from "./board-data";
import { useBoard, useToday } from "./use-board";

/**
 * Composer pill that summarizes the workspace's open jobs and opens the board when pressed. It
 * hides once every job is done, so a finished workspace shows nothing above the composer.
 */
export function makeJobsPill(openBoard: (workspaceId: string) => void) {
  return function JobsPill({ workspaceId }: PluginComposerPillItemProps) {
    const board = useBoard(workspaceId);
    const today = useToday();
    if (!workspaceId) return null;
    const counts = countStates(board.jobs, today);
    const open = board.jobs.length - counts.done;
    if (open === 0) return null;
    const parts = [`ジョブ ${open}`];
    if (counts["needs-you"] > 0) parts.push(`判断待ち ${counts["needs-you"]}`);
    if (counts["to-check"] > 0) parts.push(`確認待ち ${counts["to-check"]}`);
    return (
      <ComposerPill icon="ListTodo" label={parts.join(" · ")} title="ジョブボードを開く" onPress={() => openBoard(workspaceId)} />
    );
  };
}
