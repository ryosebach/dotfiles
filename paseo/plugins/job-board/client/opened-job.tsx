import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useContext, useLayoutEffect } from "react";
import { tickedByUser, waitsOnUser } from "../shared/board";
import { mentionsReference } from "./board-data";
import { JobDetail, type Flow } from "./job-detail";
import { useRepo, type Navigation } from "./links";
import { useBoard, useTick, type Ticked } from "./use-board";
import { CursorContext } from "./use-cursor";
import { focusOn } from "./web";

/** A job opened in the detail view, by its workspace; `answer` focuses the reply field. */
export type Opened = { workspaceId: string; id: number; answer: boolean };

/** The detail view of a job opened on a page of every workspace's jobs, read from its own board. */
export function OpenedJob({
  hostId,
  opened,
  theme,
  compact,
  navigation,
  onTicked,
  onClose,
  onStep,
  flow,
}: {
  hostId: string;
  opened: Opened;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  navigation: Navigation;
  onTicked: (ticked: readonly Ticked[]) => void;
  onClose: () => void;
  /** Goes to the next job on the page, or to the one before it. */
  onStep?: (step: 1 | -1) => boolean;
  flow?: Flow;
}) {
  const board = useBoard(opened.workspaceId);
  const job = board.jobs.find((candidate) => candidate.id === opened.id);
  const repo = useRepo(opened.workspaceId, job ? mentionsReference([job]) : false);
  const tick = useTick(opened.workspaceId, (ticked) => onTicked([ticked]));
  // Closed, the view leaves the focus on the cursor's card, which may not be the one it was opened from.
  const cursor = useContext(CursorContext);
  useLayoutEffect(() => () => focusOn(cursor?.current?.node()), [cursor]);
  if (!job) return null;
  return (
    <JobDetail
      hostId={hostId}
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
      onStep={onStep}
      flow={flow}
    />
  );
}
