import { useWorkspace, type PluginScreenProps, type WorkspaceRef } from "@getpaseo/plugin/client";
import { memo, useContext, useEffect, useState } from "react";
import { putOff, tickedByUser, waitsOnUser } from "../shared/board";
import { boardOfWorkspace, mentionsReference } from "./board-data";
import type { Acts } from "./cursor";
import { DayPicker } from "./day-picker";
import { JobCard } from "./job-card";
import { useRepo, type Navigation } from "./links";
import { usePlanMove, useTick, useToday, type Ticked } from "./use-board";
import { CursorContext, useIsCurrent } from "./use-cursor";
import { focusOn } from "./web";

/** What the cards of a page of every workspace's jobs share, whichever view they are on. */
export type CardShared = {
  theme: PluginScreenProps["theme"];
  navigation: Navigation;
  onOpen: (workspaceId: string, id: number, answer: boolean) => void;
  /** Told the jobs the user ticked done, so that the page can offer to put them back. */
  onTicked: (ticked: readonly Ticked[]) => void;
};

type CardOf = CardShared & {
  workspace: WorkspaceRef;
  id: number;
  /** What the card stands in, for the page's cursor: a section, a workspace or a column. */
  group: string;
};

/**
 * A job's card on a page of every workspace's jobs: what `JobCard` takes, read from the board of the
 * job's own workspace, with the days to put it off until under it when asked. The view adds what is
 * its own. Null once the job is gone from its board.
 */
export function usePageCard({ workspace, id, group, theme, navigation, onOpen, onTicked }: CardOf) {
  const workspaceId = workspace.id;
  const today = useToday();
  const job = useWorkspace(workspace, (snapshot) => boardOfWorkspace(snapshot).jobs.find((candidate) => candidate.id === id) ?? null);
  const place = useWorkspace(workspace, (snapshot) => snapshot.title || snapshot.name);
  const repo = useRepo(workspaceId, job ? mentionsReference([job]) : false);
  const tick = useTick(workspaceId, (ticked) => onTicked([ticked]));
  const { move, pending } = usePlanMove(workspaceId, id);
  const cursor = useContext(CursorContext);
  const current = useIsCurrent({ workspaceId, id }, group);
  const [picking, setPicking] = useState(false);
  // The days go as the cursor moves on, so that their keys never act on a card the user has left.
  useEffect(() => {
    if (!current) setPicking(false);
  }, [current]);
  if (!job) return null;
  const busy = pending || tick.pending.includes(id);
  const waits = waitsOnUser(job.state);
  const pick = () => setPicking((value) => !value);
  const acts: Acts =
    waits && !busy
      ? {
          later: pick,
          close: picking ? pick : undefined,
          undo: putOff(job, today) ? () => move({ to: "now" }) : undefined,
        }
      : {};
  return {
    job,
    place: place ?? undefined,
    today,
    busy,
    move,
    picking,
    pick,
    closePicker: () => setPicking(false),
    acts,
    card: {
      job,
      theme,
      repo,
      navigation,
      pending: busy,
      spot: { workspaceId, group },
      onOpen: (jobId: number, answer: boolean) => onOpen(workspaceId, jobId, answer),
      onTick: waits ? () => tick.run([id]) : undefined,
      onUndo: tickedByUser(job) ? () => tick.undo([id]) : undefined,
      under: picking ? (
        <DayPicker
          theme={theme}
          today={today}
          disabled={busy}
          keys={cursor !== null}
          onPick={(until) => {
            move({ to: "later", until });
            setPicking(false);
            // The focus was on the days, which are gone.
            cursor?.leave({ workspaceId, id });
            focusOn(cursor?.current?.node());
          }}
        />
      ) : null,
    },
  };
}

/** A job's card on the list or on the board. `showPlace` names its workspace, `showState` its state. */
export const PageCard = memo(function PageCard({ showPlace = false, showState = false, ...of }: CardOf & { showPlace?: boolean; showState?: boolean }) {
  const page = usePageCard(of);
  if (!page) return null;
  return <JobCard {...page.card} acts={page.acts} place={showPlace ? page.place : undefined} showState={showState} />;
});
