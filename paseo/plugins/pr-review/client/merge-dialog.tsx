import { useActionHandler, useActionScope } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { MergeInfo, MergeMethod, PrDetail } from "../shared/contracts";
import { ACTIONS, SCOPES } from "./actions";
import { MONOSPACE } from "./palette";
import { Button, type Theme } from "./parts";
import type { ReviewActions } from "./queries";
import { MERGE_METHODS, type Readiness } from "./readiness";

const METHOD_ICONS: Record<string, string> = { MERGE: "GitMerge", SQUASH: "Layers", REBASE: "GitBranch" };

/**
 * Asks before merging, and says what will happen. The body unmounts when the dialog closes, so
 * Cmd+Enter cannot merge anything with the dialog closed, and every opening starts over.
 */
export function MergeDialog({
  theme,
  pr,
  merge,
  ready,
  pending,
  actions,
  open,
  onClose,
}: {
  theme: Theme;
  pr: PrDetail;
  merge: MergeInfo;
  ready: Readiness;
  pending: number;
  actions: ReviewActions;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Modal title="PR をマージ" open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <Modal.Content>
        {open ? <MergeBody theme={theme} pr={pr} merge={merge} ready={ready} pending={pending} actions={actions} onClose={onClose} /> : null}
      </Modal.Content>
    </Modal>
  );
}

function MergeBody({
  theme,
  pr,
  merge,
  ready,
  pending,
  actions,
  onClose,
}: {
  theme: Theme;
  pr: PrDetail;
  merge: MergeInfo;
  ready: Readiness;
  pending: number;
  actions: ReviewActions;
  onClose: () => void;
}) {
  const [method, setMethod] = useState<string | null>(ready.method);
  const small = theme.fontSize?.sm ?? 12;
  const busy = actions.merge.isPending;
  const chosen = method !== null && merge.methods.includes(method) ? (method as MergeMethod) : null;
  const canRun = ready.canMerge && chosen !== null && !busy;
  const run = () => {
    if (canRun) actions.merge.mutate(chosen, { onSuccess: onClose });
  };

  // A scope inside the dialog stays active while it is open; the review screen's keys do not.
  const scope = useActionScope(SCOPES.merge);
  useActionHandler(ACTIONS.mergeRun.id, run, { scope, enabled: canRun });

  return (
    <>
      <View style={{ gap: 4 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14, fontWeight: "600" }}>{pr.title}</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>
          {`${pr.author ?? "不明なユーザー"}  ·  `}
          <Text style={{ fontFamily: MONOSPACE }}>{`${pr.baseRef} ← ${pr.headRef}`}</Text>
        </Text>
      </View>
      <View style={{ gap: 6 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>マージの方法</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {merge.methods.map((value) => (
            <Button
              key={value}
              theme={theme}
              icon={METHOD_ICONS[value] ?? "GitMerge"}
              label={MERGE_METHODS[value]?.label ?? value}
              active={method === value}
              onPress={() => setMethod(value)}
            />
          ))}
        </View>
        {chosen ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>{MERGE_METHODS[chosen]?.description}</Text> : null}
      </View>
      <View style={{ gap: 4 }}>
        {ready.reasons.map((reason) => (
          <Text key={reason} style={{ color: theme.colors.statusWarning, fontSize: small }}>
            {reason}
          </Text>
        ))}
        {pending > 0 ? (
          <Text style={{ color: theme.colors.statusWarning, fontSize: small }}>
            {`送信前のコメントが ${pending} 件あります。マージしても、これらは送信されません。`}
          </Text>
        ) : null}
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, lineHeight: 18 }}>
          {`見ている最新のコミット ${pr.headSha.slice(0, 7)} から変わっていないときだけマージします。`}
          {merge.deleteBranchOnMerge ? `マージすると、ブランチ ${pr.headRef} は GitHub の設定で自動で削除されます。` : ""}
        </Text>
        {chosen === "REBASE" ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>リベースでは、マージコミットを作りません。</Text>
        ) : chosen && merge.headlines[chosen] ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>
            {"コミットメッセージ（GitHub の既定）："}
            <Text style={{ color: theme.colors.foreground, fontFamily: MONOSPACE }}>{merge.headlines[chosen]}</Text>
          </Text>
        ) : null}
      </View>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button theme={theme} icon="X" label="キャンセル" onPress={onClose} />
        <Button
          theme={theme}
          icon="GitMerge"
          label={busy ? "マージ中" : "マージする"}
          active
          disabled={!canRun}
          shortcut={ACTIONS.mergeRun.id}
          onPress={run}
        />
      </View>
    </>
  );
}
