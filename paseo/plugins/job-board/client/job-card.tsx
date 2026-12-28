import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { putOff, waitsOnUser, type Job } from "../shared/board";
import { dayLabel } from "../shared/day";
import type { Acts } from "./cursor";
import { LinkPills, NoteText, mainLink, openLink, openableLinks, useChat, type Navigation } from "./links";
import { STATE_STYLES, cardTone, stateTone, type Tone } from "./palette";
import { useToday } from "./use-board";
import { useCard, type Spot } from "./use-cursor";
import { watchHover } from "./web";

type Theme = PluginWorkspacePanelProps["theme"];

/**
 * A job's card, on the board and on the overview: everything about the job sits inside it, its links
 * and its tick too, and the reply button of a job that waits on the user's decision. A job the user
 * ticked done has a button that takes that back where the tick was. Pressing the card anywhere but on
 * those buttons, or on an address in its note, opens the detail view. The card lights up while the
 * pointer is over any part of it. `showState` puts the job's state on the card, for a list that mixes
 * states, and `place` the workspace it belongs to, for one that mixes those. A job the user put off
 * says until when. The day's list adds why a job is on it under the title (`lead`), a button before
 * the tick (`corner`), buttons that move the job, in a row with its reply button (`foot`), and what
 * one of those opens (`under`). On a page with a cursor, `spot` puts the card under it: the card
 * lights up while the cursor is on it, and the keys do what its buttons do, and what `acts` adds.
 */
export const JobCard = memo(function JobCard({
  job,
  theme,
  repo,
  navigation,
  pending,
  onOpen,
  onTick,
  onUndo,
  showState = false,
  place,
  lead,
  corner,
  foot,
  under,
  spot,
  acts,
}: {
  job: Job;
  theme: Theme;
  repo: string | null;
  navigation: Navigation;
  pending: boolean;
  /** Opens the job's detail view; `answer` focuses its reply field. */
  onOpen: (id: number, answer: boolean) => void;
  /** Marks the job done; given only while it waits on the user. */
  onTick?: () => void;
  /** Puts the job back as it was before the user ticked it done; given only for such a job. */
  onUndo?: () => void;
  showState?: boolean;
  /** The name of the job's workspace. */
  place?: string;
  lead?: ReactNode;
  corner?: ReactNode;
  foot?: ReactNode;
  under?: ReactNode;
  spot?: Spot;
  acts?: Acts;
}) {
  const today = useToday();
  const until = putOff(job, today) ? job.later : undefined;
  const box = useRef<View>(null);
  const [hovered, setHovered] = useState(false);
  // A Pressable's own hover ends as the pointer moves onto a button inside it, such as a link, so
  // the card watches the pointer itself.
  useEffect(
    () =>
      watchHover(
        box.current,
        () => setHovered(true),
        () => setHovered(false),
      ),
    [],
  );
  const tone = useMemo(() => stateTone(job.state, theme.colors), [job.state, theme]);
  const card = useMemo(() => cardTone(job.state, theme.colors), [job.state, theme]);
  const links = useMemo(() => openableLinks(job.links, navigation), [job.links, navigation]);
  const done = job.state === "done";
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  const muted = theme.colors.foregroundMuted;
  const checks = job.checks ?? [];
  const ticked = checks.filter((check) => check.done).length;
  // A reply goes to the agent that last changed the job, so a job with no agent on record takes none.
  const canAnswer = job.state === "needs-you" && job.agent !== undefined;
  const link = mainLink(links);
  const chat = useChat(job.agent?.id, spot?.workspaceId, navigation);
  const current = useCard(box, job.id, spot, {
    ...acts,
    open: () => onOpen(job.id, false),
    answer: waitsOnUser(job.state) && job.agent ? () => onOpen(job.id, true) : undefined,
    done: pending ? undefined : onTick,
    undo: pending ? undefined : (onUndo ?? acts?.undo),
    link: link ? () => openLink(link, navigation) : undefined,
    chat,
  });
  const { label, icon } = STATE_STYLES[job.state];
  const answer = canAnswer ? <AnswerButton jobId={job.id} tone={tone} fontSize={small} onPress={() => onOpen(job.id, true)} /> : null;
  return (
    <Pressable
      ref={box}
      accessibilityRole="button"
      accessibilityLabel={`ジョブ ${job.id}「${job.title}」の詳細を開く`}
      onPress={() => onOpen(job.id, false)}
      style={({ pressed }) => ({
        gap: 8,
        paddingVertical: 8,
        paddingHorizontal: 10,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: current ? theme.colors.accent : hovered ? card.hoverBorder : card.border,
        backgroundColor: current || hovered || pressed ? card.hoverBackground : card.background,
        opacity: pending ? 0.5 : 1,
        // The ring of the cursor stands for the browser's own, which a card with the focus would have.
        ...(current ? { boxShadow: `0 0 0 1px ${theme.colors.accent}`, outlineWidth: 0 } : {}),
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <Text style={{ color: done ? muted : tone.label, fontWeight: "700", fontSize: base, minWidth: 28, fontVariant: ["tabular-nums"] }}>
          #{job.id}
        </Text>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text testID={`job-voice-title:${job.id} ${label}`} style={{ color: done ? muted : theme.colors.foreground, fontWeight: "600", fontSize: base }}>{job.title}</Text>
          {lead}
          {job.note !== "" ? <NoteText note={job.note} repo={repo} color={muted} linkColor={tone.label} fontSize={small} /> : null}
          {done && job.checkedByUser ? <Text style={{ color: muted, fontSize: small }}>あなたが確認済み</Text> : null}
          {showState || place || until || checks.length > 0 || job.detail ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, rowGap: 4, marginTop: 2 }}>
              {showState ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                  <Icon name={icon} size={12} color={tone.label} />
                  <Text style={{ color: tone.label, fontSize: small, fontWeight: "600" }}>{label}</Text>
                </View>
              ) : null}
              {until ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                  <Icon name="CalendarDays" size={12} color={muted} />
                  <Text style={{ color: muted, fontSize: small, fontWeight: "600" }}>{`${dayLabel(until, today)}まで、あとで`}</Text>
                </View>
              ) : null}
              {place ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1, minWidth: 0 }}>
                  <Icon name="FolderGit2" size={12} color={muted} />
                  <Text numberOfLines={1} style={{ flexShrink: 1, color: muted, fontSize: small }}>
                    {place}
                  </Text>
                </View>
              ) : null}
              {checks.length > 0 ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                  <Icon name="ListChecks" size={12} color={muted} />
                  <Text style={{ color: muted, fontSize: small, fontVariant: ["tabular-nums"] }}>
                    {ticked}/{checks.length}
                  </Text>
                </View>
              ) : null}
              {job.detail ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                  <Icon name="FileText" size={12} color={muted} />
                  <Text style={{ color: muted, fontSize: small }}>説明</Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
        {corner}
        {onTick ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`ジョブ ${job.id} を完了にする`}
            disabled={pending}
            onPress={onTick}
            hitSlop={8}
            style={{ paddingTop: 1 }}
          >
            <Icon name="CircleCheck" size={18} color={muted} />
          </Pressable>
        ) : null}
        {onUndo ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`ジョブ ${job.id} の完了を取り消す`}
            disabled={pending}
            onPress={onUndo}
            hitSlop={8}
            style={{ paddingTop: 1 }}
          >
            <Icon name="Undo2" size={18} color={muted} />
          </Pressable>
        ) : null}
      </View>
      {links.length > 0 || (answer && !foot) ? (
        <View style={{ paddingLeft: 36 }}>
          <LinkPills links={links} navigation={navigation} theme={theme} borderColor={tone.border} before={foot ? null : answer} />
        </View>
      ) : null}
      {foot ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, paddingLeft: 36 }}>
          {answer}
          {foot}
        </View>
      ) : null}
      {under ? (
        // A press here, such as into a field, is no press of the card, so it goes no further.
        <Pressable accessible={false} tabIndex={-1} onPress={() => undefined} style={{ paddingLeft: 36, cursor: "auto" }}>
          {under}
        </Pressable>
      ) : null}
    </Pressable>
  );
});

/** The button on a card that opens the job's detail view with its reply field ready to type in. */
function AnswerButton({ jobId, tone, fontSize, onPress }: { jobId: number; tone: Tone; fontSize: number; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`ジョブ ${jobId} に答える`}
      onPress={onPress}
      hitSlop={4}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: tone.border,
        backgroundColor: tone.background,
      }}
    >
      <Icon name="MessageSquareReply" size={12} color={tone.label} />
      <Text style={{ color: tone.label, fontSize, fontWeight: "600" }}>答える</Text>
    </Pressable>
  );
}
