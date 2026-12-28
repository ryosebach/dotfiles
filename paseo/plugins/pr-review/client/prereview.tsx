import { noteTag, suggestionTag } from "./voice-notes";
import { AgentChat, Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import {
  PREREVIEW_IDLE_DAYS,
  effortLabel,
  type PrDetail,
  type PrereviewEffort,
  type PrereviewModel,
  type PrereviewStatus,
  type Stack,
  type StoredReview,
  type Suggestion,
} from "../shared/contracts";
import { FALLBACK_PREREVIEW_MODELS, effortFits, modelLabel, modelOf } from "../shared/models";
import { stackRunLayers } from "../shared/stack-run";
import { severityBadge, timeAgo } from "./labels";
import { MONOSPACE, badgeColors, buttonColors, withAlpha } from "./palette";
import { AgentMarkdown } from "./markdown-body";
import { Badge, Button, errorText, type Theme } from "./parts";
import { usePrereviewModels, type usePrereviewActions } from "./queries";

/**
 * Suggestions the user has dismissed or turned into a comment, while the app runs. Each one is
 * known by its head commit, place and text, so a new run starts with none hidden.
 */
const handled = new Set<string>();
const listeners = new Set<() => void>();
let handledVersion = 0;

/** A suggestion with the key it is dismissed or adopted by. */
export type PlacedSuggestion = { id: string; suggestion: Suggestion };

export function suggestionKey(headSha: string, suggestion: Suggestion): string {
  return [headSha, suggestion.path, suggestion.side, suggestion.startLine ?? "", suggestion.line, suggestion.body].join("\u0000");
}

export function markHandled(key: string): void {
  handled.add(key);
  handledVersion += 1;
  for (const listener of listeners) listener();
}

/** Re-renders when a suggestion is dismissed or adopted, and tells which ones are. */
export function useHandledSuggestions(): (key: string) => boolean {
  const version = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => handledVersion,
  );
  return useMemo(() => (key: string) => handled.has(key), [version]);
}

/** The models offered last, Paseo's of the day; a question from the diff reads them too. */
let knownModels: readonly PrereviewModel[] = FALLBACK_PREREVIEW_MODELS;
/** The model picked last, so the next pre-review starts with it. */
let lastModel: string = FALLBACK_PREREVIEW_MODELS[0].provider;
/** The effort picked last, with the model picked last on the same screen; null for the provider's default. */
let lastEffort: PrereviewEffort | null = null;

/** The model picked last while it is still offered, else the default: Opus, the first offered. */
const offeredModel = (models: readonly PrereviewModel[], provider: string) => (modelOf(models, provider) ? provider : models[0].provider);

/** The model a question from the diff starts an agent with, when the pull request has none. */
export const preferredModel = () => offeredModel(knownModels, lastModel);
/** The effort picked last, when the model takes it, so a pair the daemon refuses is never sent. */
export const preferredEffort = () => (effortFits(modelOf(knownModels, preferredModel()), lastEffort) ? lastEffort : null);
export const preferredModelLabel = () => runLabel(preferredModel(), preferredEffort());

type Actions = ReturnType<typeof usePrereviewActions>;

const SEVERITY_ORDER = ["must", "should", "question", "nit"];

/** A review in the history: an agent that went on to a new commit hands back one per commit. */
const reviewKey = (review: StoredReview) => `${review.agentId}@${review.headSha}`;

/** The model's name: Paseo's while it is offered, else one made of its id, for one no longer offered. */
const shownModel = (provider: string | null) => modelOf(knownModels, provider)?.label ?? modelLabel(provider);
/** Paseo's state of an agent, in words. */
const AGENT_STATES: Readonly<Record<string, string>> = {
  initializing: "起動中",
  running: "実行中",
  idle: "待機中",
  closed: "休止中",
  error: "エラー",
  archived: "片付け済み",
};
const agentState = (status: string | null) => (status ? (AGENT_STATES[status] ?? status) : "不明");

/** The model, and the effort when one was chosen. */
const runLabel = (provider: string | null, effort: string | null) => `${shownModel(provider)}${effort ? `・${effortLabel(effort)}` : ""}`;

function when(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * The pre-review of a pull request: starting one, watching its agent, and reading what it handed
 * back, the latest or an earlier one. On a wide overview it is a column of its own.
 */
export function PrereviewPanel({
  theme,
  pr,
  status,
  loading,
  error,
  actions,
  onOpenFile,
  variant,
  chatOpen,
  onChatOpen,
  onClose,
  stack,
}: {
  theme: Theme;
  pr: PrDetail;
  status: PrereviewStatus | undefined;
  loading: boolean;
  error: unknown;
  actions: Actions;
  onOpenFile: (path: string) => void;
  variant: "side" | "inline";
  /** The conversation with the agent is open. The screen opens it too, after a question from the diff. */
  chatOpen: boolean;
  onChatOpen: (open: boolean) => void;
  /** Closes the side pane. */
  onClose?: () => void;
  /** The stack the pull request is in, whose layers next to it one agent can review together. */
  stack?: { stack: Stack; position: number | null } | null;
}) {
  // Paseo's models of the day. A model picked before and no longer offered gives way to the default.
  const offered = usePrereviewModels();
  useEffect(() => {
    knownModels = offered;
  }, [offered]);
  const [pickedModel, setModel] = useState(lastModel);
  const model = offeredModel(offered, pickedModel);
  const [chosenEffort, setEffort] = useState<PrereviewEffort | null>(lastEffort);
  const effort = effortFits(modelOf(offered, model), chosenEffort) ? chosenEffort : null;
  const setChatOpen = (update: boolean | ((open: boolean) => boolean)) => onChatOpen(typeof update === "function" ? update(chatOpen) : update);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const small = theme.fontSize?.sm ?? 12;
  const muted = { color: theme.colors.foregroundMuted, fontSize: small, lineHeight: 18 };
  const run = status?.run ?? null;
  const isHandled = useHandledSuggestions();

  // The archive button asks once more, then forgets after a few seconds.
  useEffect(() => {
    if (!confirmArchive) return;
    const timer = setTimeout(() => setConfirmArchive(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmArchive]);

  // Every review handed back, newest first. The current run's comes from its workspace too, in
  // case the plugin's store could not keep it.
  const reviews = useMemo<StoredReview[]>(() => {
    const history = status?.history ?? [];
    const live = run?.result && run.agentId && !history.some((entry) => entry.agentId === run.agentId && entry.headSha === run.result?.headSha)
      ? [{ ...run.result, agentId: run.agentId, provider: run.provider ?? "", effort: run.effort, startedAt: run.startedAt }]
      : [];
    return [...live, ...history];
  }, [status, run]);
  const shown = reviews.find((review) => reviewKey(review) === picked) ?? reviews[0] ?? null;

  const archive = () => {
    if (!confirmArchive) return setConfirmArchive(true);
    setConfirmArchive(false);
    setChatOpen(false);
    actions.archive.mutate();
  };

  if (loading) return <Text style={muted}>AI の事前レビューを読み込み中</Text>;
  if (!status) return <Text style={muted}>{`AI の事前レビューの状態を取得できませんでした。${errorText(error)}`}</Text>;
  // Nothing to show and nothing to start: one quiet line.
  if (!status.cloned && run === null && reviews.length === 0) {
    return <Text style={muted}>AI の事前レビューは、手元に clone してあるリポジトリの PR で使えます。</Text>;
  }

  const working = run !== null && (run.agentStatus === "running" || run.agentStatus === "initializing");
  // The pre-review, or the review handed back last, looks at an older commit than the pull request's.
  const reviewedHead = run?.headSha ?? reviews[0]?.headSha ?? null;
  const behind = status.cloned && reviewedHead !== null && reviewedHead !== pr.headSha && pr.state === "OPEN";
  // The run's own agent is there and waiting, so a re-review goes on in its session. One Paseo put to
  // rest after an hour without use (closed) opens again from its session when it is sent the review.
  const resting = run !== null && run.agentStatus === "closed";
  const goesOn = run !== null && (run.agentStatus === "idle" || resting);
  const models = (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      <Text style={muted}>モデル</Text>
      {offered.map((option) => (
        <Chip
          key={option.provider}
          theme={theme}
          label={option.label}
          active={model === option.provider}
          onPress={() => {
            // An effort the new model does not take goes back to the default. The pair is kept
            // together, as another open pull request may have picked the last one.
            const next = effortFits(option, effort) ? effort : null;
            lastModel = option.provider;
            lastEffort = next;
            setModel(option.provider);
            setEffort(next);
          }}
        />
      ))}
    </View>
  );
  // The efforts the picked model takes. 設定どおり chooses none: Paseo then sets no thinking option,
  // and Claude Code goes by the user's own settings (effortLevel), which may differ from model to
  // model and from Paseo's listed default. The note says so, as "default" reads like Medium.
  const efforts = (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <Text style={muted}>思考</Text>
        {[null, ...(modelOf(offered, model)?.efforts ?? [])].map((option) => (
          <Chip
            key={option ?? "default"}
            theme={theme}
            label={option ? effortLabel(option) : "設定どおり"}
            active={effort === option}
            onPress={() => {
              lastModel = model;
              lastEffort = option;
              setEffort(option);
            }}
          />
        ))}
      </View>
      {effort === null ? <Text style={muted}>設定どおりは、Claude Code の設定（effortLevel）に従います。</Text> : null}
    </View>
  );
  // A resting agent can be talked to as well: a message opens it again. Only an archived one is gone.
  const chatAvailable = typeof AgentChat === "function" && run !== null && run.agentId !== null && run.agentStatus !== "archived";
  // The group of layers of the stack this one is in, reviewed by one agent; only when the user asks.
  const plan = stack && stack.position !== null && pr.state === "OPEN" ? stackRunLayers(stack.stack, stack.position) : null;
  // The pre-review this pull request is in covers several layers of its stack.
  const stackRun = run?.stack ?? null;
  const names = (numbers: number[]) => numbers.map((number) => `#${number}`).join("、");

  return (
    <View
      style={{
        gap: 10,
        padding: variant === "side" ? 0 : 12,
        borderWidth: variant === "side" ? 0 : 1,
        borderColor: theme.colors.border,
        borderRadius: 10,
        backgroundColor: variant === "side" ? "transparent" : theme.colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="Sparkles" size={16} color={theme.colors.foregroundMuted} />
        <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14, fontWeight: "600" }}>AI の事前レビュー</Text>
        {onClose ? (
          <Pressable accessibilityRole="button" accessibilityLabel="事前レビューの欄を閉じる" onPress={onClose} hitSlop={8}>
            <Icon name="PanelRightClose" size={16} color={theme.colors.foregroundMuted} />
          </Pressable>
        ) : null}
      </View>

      {behind && reviewedHead && !stackRun ? (
        <View style={{ gap: 8, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: small, fontWeight: "600" }}>
            {`PR に新しいコミットが push されました（${reviewedHead.slice(0, 7)} → ${pr.headSha.slice(0, 7)}）`}
          </Text>
          <Text style={muted}>
            {goesOn
              ? "押すと、今のエージェントがワークツリーを新しいコミットに進めて、続けて見直します。やり取りは残ります。"
              : run !== null
                ? "押すと、今のワークスペースを片付けて、新しいエージェントが前回の案を踏まえて、変わったところを中心に見直します。"
                : "新しいエージェントが前回の案を踏まえて、変わったところを中心に見直します。"}
          </Text>
          {goesOn ? null : (
            <>
              {models}
              {efforts}
            </>
          )}
          <View style={{ flexDirection: "row" }}>
            <Button
              theme={theme}
              icon="RefreshCw"
              label={actions.rereview.isPending ? "準備中" : "新しいコミットをレビューし直す"}
              active
              disabled={actions.rereview.isPending || working}
              onPress={() =>
                actions.rereview.mutate(
                  goesOn && run?.provider ? { headSha: pr.headSha, provider: run.provider } : { headSha: pr.headSha, provider: model, effort: effort ?? undefined },
                )
              }
            />
          </View>
          {working ? <Text style={muted}>エージェントが動いている間は、レビューし直せません。終わってから押してください。</Text> : null}
        </View>
      ) : null}

      {/* A stack pre-review does not go on to new commits; it is archived and started again. */}
      {behind && reviewedHead && stackRun ? (
        <View style={{ gap: 8, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: small, fontWeight: "600" }}>
            {`PR に新しいコミットが push されました（${reviewedHead.slice(0, 7)} → ${pr.headSha.slice(0, 7)}）`}
          </Text>
          <Text style={muted}>Stack の事前レビューは、新しいコミットに続けて進められません。片付けてから、始め直してください。前回の案は「これまで」に残ります。</Text>
        </View>
      ) : null}

      {run !== null ? (
        <View style={{ gap: 8 }}>
          {stackRun ? (
            <Text style={muted}>
              {`Stack の ${stackRun.layers.length} 層（${names(stackRun.layers.map((layer) => layer.number))}）をまとめた事前レビューです。ワークツリーは #${stackRun.checkedOut} をチェックアウトしています。この PR の案はここに、ほかの層の案はそれぞれの PR の欄に出ます。` +
                `レビューを渡した層：${names(stackRun.layers.filter((layer) => layer.reviewed).map((layer) => layer.number)) || "まだありません"}。`}
            </Text>
          ) : null}
          {working ? (
            <Text style={muted}>
              {stackRun
                ? `エージェント（${runLabel(run.provider, run.effort)}）が Stack の ${stackRun.layers.length} 層をレビューしています。${timeAgo(run.startedAt)}に開始。`
                : run.kind === "ask" || run.result
                  ? `エージェント（${runLabel(run.provider, run.effort)}）が答えています。`
                  : `エージェント（${runLabel(run.provider, run.effort)}）がレビューしています。${timeAgo(run.startedAt)}に開始。`}
            </Text>
          ) : null}
          {!working && run.kind === "ask" && !run.result ? (
            <View style={{ gap: 6 }}>
              <Text style={muted}>差分の行から聞いた質問のやり取りです。PR 全体のレビューも、このエージェントに頼めます。</Text>
              <View style={{ flexDirection: "row" }}>
                <Button
                  theme={theme}
                  icon="Sparkles"
                  label={actions.ask.isPending ? "送信中" : "PR 全体をレビューしてもらう"}
                  disabled={actions.ask.isPending || run.headSha !== pr.headSha}
                  onPress={() =>
                    actions.ask.mutate({
                      headSha: pr.headSha,
                      provider: run.provider ?? model,
                      text: "この PR 全体をレビューして、まとめと案を pr_review_submit で渡してください。",
                    })
                  }
                />
              </View>
            </View>
          ) : null}
          {!working && !run.result && run.kind !== "ask" ? (
            <Text style={{ ...muted, color: theme.colors.statusWarning }}>
              {`エージェントは${stackRun ? "この PR の" : ""}案を渡さずに止まりました（状態：${agentState(run.agentStatus)}）。やり取りを見て続きを頼むか、片付けてやり直してください。`}
            </Text>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {chatAvailable ? (
              <Button
                theme={theme}
                icon="MessageCircle"
                label={chatOpen ? "やり取りを閉じる" : "エージェントと話す"}
                active={chatOpen}
                onPress={() => setChatOpen((value) => !value)}
              />
            ) : null}
            <Button
              theme={theme}
              icon="Archive"
              label={actions.archive.isPending ? "片付け中" : confirmArchive ? (stackRun ? "もう一度押すと、まとめて片付けます" : "もう一度押すと片付けます") : "片付ける"}
              active={confirmArchive}
              disabled={actions.archive.isPending}
              onPress={archive}
            />
          </View>
          {resting ? (
            <Text style={muted}>1 時間使われなかったので、Paseo がエージェントを休ませています。話しかけると、それまでのやり取りの続きから再開します。</Text>
          ) : null}
          {!working ? (
            <Text style={muted}>
              {stackRun
                ? `片付けると、まとめた事前レビューのワークツリーとエージェントを消します。どの層の欄から片付けても同じです。案はそれぞれの PR に残ります。すべての層がマージかクローズされたときと、エージェントとのやり取りが ${PREREVIEW_IDLE_DAYS} 日ないときは、自動で片付けます。`
                : `片付けると、ワークツリーとエージェントを消します。案はここに残ります。PR がマージかクローズされたときと、エージェントとのやり取りが ${PREREVIEW_IDLE_DAYS} 日ないときは、自動で片付けます。`}
            </Text>
          ) : null}
          {chatOpen && chatAvailable && run.agentId ? (
            <View style={{ height: variant === "side" ? 520 : 460, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, overflow: "hidden" }}>
              <AgentChat
                agentId={run.agentId}
                composer={{ controls: "none", placeholder: stackRun ? "どの PR についてかを添えて、エージェントに聞く" : "この PR について、エージェントに聞く" }}
              />
            </View>
          ) : null}
        </View>
      ) : status.cloned && !behind ? (
        <View style={{ gap: 8 }}>
          <Text style={muted}>
            {reviews.length > 0
              ? "別のモデルや思考の深さで、もう一度レビューできます。"
              : "この PR をチェックアウトしたワークツリーで、エージェントがレビューの案を書きます。案は差分の中に出し、GitHub には何も送りません。ワークスペースはサイドバーに出さず、案が届いたら通知します。"}
          </Text>
          {models}
          {efforts}
          <View style={{ flexDirection: "row" }}>
            <Button
              theme={theme}
              icon="Sparkles"
              label={actions.start.isPending ? "準備中" : reviews.length > 0 ? "もう一度レビューする" : "事前レビューを始める"}
              active
              disabled={actions.start.isPending}
              onPress={() => actions.start.mutate({ headSha: pr.headSha, provider: model, effort: effort ?? undefined })}
            />
          </View>
        </View>
      ) : null}

      {run === null && status.cloned && plan ? (
        plan.layers ? (
          <View style={{ gap: 8 }}>
            <Text style={muted}>
              {`Stack の ${plan.layers.length} 層（${names(plan.layers.map((layer) => layer.number))}、変更 ${plan.lines} 行）を、1 つのエージェントでまとめてレビューすることもできます。ワークツリーは #${plan.layers[plan.layers.length - 1].number} をチェックアウトし、案はそれぞれの PR の欄と差分に出ます。`}
            </Text>
            <View style={{ flexDirection: "row" }}>
              <Button
                theme={theme}
                icon="Layers"
                label={actions.startStack.isPending ? "準備中" : `${plan.layers.length} 層をまとめてレビューする`}
                disabled={actions.startStack.isPending || actions.start.isPending}
                onPress={() =>
                  actions.startStack.mutate({ headSha: pr.headSha, provider: model, effort: effort ?? undefined, numbers: plan.layers.map((layer) => layer.number) })
                }
              />
            </View>
          </View>
        ) : (
          <Text style={muted}>{`Stack をまとめてのレビューはできません。${plan.reason}`}</Text>
        )
      ) : null}

      {reviews.length > 1 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Text style={muted}>これまで</Text>
          {reviews.map((review, index) => (
            <Chip
              key={reviewKey(review)}
              theme={theme}
              label={index === 0 ? `最新 ${when(review.submittedAt)}` : when(review.submittedAt)}
              active={shown !== null && reviewKey(review) === reviewKey(shown)}
              onPress={() => setPicked(reviewKey(review))}
            />
          ))}
        </View>
      ) : null}

      {shown ? <ReviewView theme={theme} pr={pr} review={shown} isHandled={isHandled} onOpenFile={onOpenFile} /> : null}
    </View>
  );
}

/** One review the agent handed back: the summary, then the suggestions by file. */
function ReviewView({
  theme,
  pr,
  review,
  isHandled,
  onOpenFile,
}: {
  theme: Theme;
  pr: PrDetail;
  review: StoredReview;
  isHandled: (key: string) => boolean;
  onOpenFile: (path: string) => void;
}) {
  const small = theme.fontSize?.sm ?? 12;
  const muted = { color: theme.colors.foregroundMuted, fontSize: small, lineHeight: 18 };
  const counts = new Map<string, number>();
  for (const suggestion of review.suggestions) counts.set(suggestion.severity, (counts.get(suggestion.severity) ?? 0) + 1);
  const byFile = new Map<string, Suggestion[]>();
  for (const suggestion of review.suggestions) byFile.set(suggestion.path, [...(byFile.get(suggestion.path) ?? []), suggestion]);
  for (const list of byFile.values()) {
    list.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.line - b.line);
  }
  const stale = review.headSha !== pr.headSha;
  return (
    <View style={{ gap: 10 }}>
      <Text style={muted}>{`${when(review.submittedAt)} · ${runLabel(review.provider, review.effort)} · ${review.headSha.slice(0, 7)}`}</Text>
      {stale ? (
        <Text style={{ ...muted, color: theme.colors.statusWarning }}>
          前のコミットに対するレビューです。行の位置がずれている場合があるので、差分の中には出しません。
        </Text>
      ) : null}
      {/* An agent's text loads no images: an image's address would be a way out for an agent with no network. */}
      {review.summary ? (
        <View testID={noteTag(stale ? "AI の事前レビュー要約 以前のコミット" : "AI の事前レビュー要約")}>
          <AgentMarkdown text={review.summary} />
        </View>
      ) : null}
      {review.suggestions.length === 0 ? (
        <Text style={muted}>コメントの案はありません。</Text>
      ) : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {SEVERITY_ORDER.filter((severity) => counts.has(severity)).map((severity) => {
            const badge = severityBadge(severity);
            return <Badge key={severity} theme={theme} spec={{ ...badge, label: `${badge.label} ${counts.get(severity)}` }} />;
          })}
        </View>
      )}
      {[...byFile.entries()].map(([path, suggestions]) => (
        <View key={path} style={{ gap: 6 }}>
          <Pressable accessibilityRole="link" accessibilityLabel={`${path} の差分を開く`} onPress={() => onOpenFile(path)} hitSlop={4}>
            <Text style={{ color: theme.colors.foreground, fontSize: small, fontFamily: MONOSPACE, textDecorationLine: "underline" }}>{breakablePath(path)}</Text>
          </Pressable>
          {suggestions.map((suggestion) => (
            <SuggestionEntry
              key={suggestionKey(review.headSha, suggestion)}
              theme={theme}
              suggestion={suggestion}
              stale={stale}
              handled={isHandled(suggestionKey(review.headSha, suggestion))}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

/**
 * A suggestion in the panel: its place, its weight, and its text, folded to a few lines. Only the
 * header and the folded text open and close it. The full text sits outside the pressable part: on
 * the web that part is a button, whose styles center text and break the Markdown's lines and lists.
 */
function SuggestionEntry({ theme, suggestion, handled, stale }: { theme: Theme; suggestion: Suggestion; handled: boolean; stale: boolean }) {
  const [open, setOpen] = useState(false);
  const badge = severityBadge(suggestion.severity);
  const small = theme.fontSize?.sm ?? 12;
  return (
    <View
      style={{
        gap: 4,
        padding: 8,
        borderRadius: 6,
        borderLeftWidth: 3,
        borderLeftColor: badgeColors(theme.colors, badge.tone).text,
        backgroundColor: theme.colors.surface2,
        opacity: handled ? 0.55 : 1,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={open ? "案を畳む" : "案の全文を開く"}
        onPress={() => setOpen((value) => !value)}
        style={{ gap: 4 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name={badge.icon} size={13} color={badgeColors(theme.colors, badge.tone).text} />
          <Text style={{ color: theme.colors.foreground, fontSize: small, fontWeight: "600" }}>{badge.label}</Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, fontFamily: MONOSPACE }}>
            {`${suggestion.side === "LEFT" ? "削除側 " : ""}${suggestion.startLine ? `${suggestion.startLine}-` : ""}${suggestion.line} 行目`}
          </Text>
          {handled ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>対応済み</Text> : null}
          <View style={{ flex: 1 }} />
          <Icon name={open ? "ChevronUp" : "ChevronDown"} size={13} color={theme.colors.foregroundMuted} />
        </View>
        {open ? null : (
          <Text style={{ color: theme.colors.foreground, fontSize: small, lineHeight: 18 }} numberOfLines={3}>
            {suggestion.body}
          </Text>
        )}
      </Pressable>
      {open ? (
        <View testID={suggestionTag(suggestion, badge.label, stale, handled)} style={{ alignItems: "stretch" }}>
          <AgentMarkdown text={suggestion.body} />
        </View>
      ) : null}
    </View>
  );
}

/** A path that wraps after its slashes rather than inside a name. Zero-width spaces mark the places. */
const breakablePath = (path: string) => path.replace(/\//g, "/\u200b");

function Chip({ theme, label, active, onPress }: { theme: Theme; label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => {
        const colors = buttonColors(theme.colors, active, pressed);
        return {
          paddingHorizontal: 10,
          paddingVertical: 2,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: active ? colors.border : theme.colors.border,
          backgroundColor: active ? colors.background : "transparent",
        };
      }}
    >
      <Text style={{ color: active ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>{label}</Text>
    </Pressable>
  );
}

/** A suggestion under its line in the diff: turn it into a comment, or put it away. */
export function SuggestionCard({
  theme,
  suggestion,
  indent,
  onAdopt,
  onDismiss,
}: {
  theme: Theme;
  suggestion: Suggestion;
  indent: number;
  onAdopt: () => void;
  onDismiss: () => void;
}) {
  const badge = severityBadge(suggestion.severity);
  const small = theme.fontSize?.sm ?? 12;
  const accent = theme.colors.accent;
  return (
    <View
      style={{
        marginLeft: indent,
        marginRight: 8,
        marginVertical: 6,
        padding: 10,
        gap: 6,
        borderWidth: 1,
        borderStyle: "dashed",
        borderColor: withAlpha(accent, 0.55, theme.colors.border),
        borderRadius: 8,
        backgroundColor: withAlpha(accent, 0.06, theme.colors.surface1),
      }}
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Icon name="Sparkles" size={14} color={theme.colors.foregroundMuted} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>AI の案</Text>
        <Icon name={badge.icon} size={13} color={badgeColors(theme.colors, badge.tone).text} />
        <Text style={{ color: theme.colors.foreground, fontSize: small }}>{badge.label}</Text>
        {suggestion.startLine ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>{`${suggestion.startLine}〜${suggestion.line} 行目`}</Text>
        ) : null}
        <View style={{ flex: 1 }} />
        <Button theme={theme} icon="MessageSquarePlus" label="コメントにする" onPress={onAdopt} />
        <Button theme={theme} icon="X" label="閉じる" onPress={onDismiss} />
      </View>
      <View testID={suggestionTag(suggestion, badge.label)}>
        <AgentMarkdown text={suggestion.body} />
      </View>
    </View>
  );
}
