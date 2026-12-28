import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { tickedByUser, waitsOnUser } from "../shared/board";
import { mentionsReference } from "./board-data";
import { JobDetail, type Flow } from "./job-detail";
import { useRepo, type Navigation } from "./links";
import { useBoard, useTick, type Ticked } from "./use-board";

/** A job opened in the detail view, by its workspace; `answer` focuses the reply field. */
export type Opened = { workspaceId: string; id: number; answer: boolean };

/** The detail view of a job opened on a page of every workspace's jobs, read from its own board. */
export function OpenedJob({
  opened,
  theme,
  compact,
  navigation,
  onTicked,
  onClose,
  flow,
}: {
  opened: Opened;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  navigation: Navigation;
  onTicked: (ticked: Ticked) => void;
  onClose: () => void;
  flow?: Flow;
}) {
  const board = useBoard(opened.workspaceId);
  const job = board.jobs.find((candidate) => candidate.id === opened.id);
  const repo = useRepo(opened.workspaceId, job ? mentionsReference([job]) : false);
  const tick = useTick(opened.workspaceId, onTicked);
  if (!job) return null;
  return (
    <JobDetail
      job={job}
      onClose={onClose}
      focusAnswer={opened.answer}
      compact={compact}
      workspaceId={opened.workspaceId}
      repo={repo}
      theme={theme}
      navigation={navigation}
      onTick={waitsOnUser(job.state) ? () => tick.run([job.id]) : undefined}
      onUndo={tickedByUser(job) ? () => tick.undo([job.id]) : undefined}
      flow={flow}
    />
  );
}
