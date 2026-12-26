import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { AT_ONCE_CHOICES, PER_DAY_CHOICES, autoSettings, type AutoSettings, type AutoStatus, type AutoTry } from "../shared/auto";
import { effortLabel, type PrereviewEffort } from "../shared/contracts";
import { repoName } from "../shared/hosts";
import { effortFits, modelFamilies } from "../shared/models";
import { timeAgo } from "./labels";
import { errorText } from "./parts";
import { useAutoStatus, usePrereviewModels } from "./queries";

const TITLE = "事前レビューの自動開始";
/** The select's name for no effort of its own, as it takes no null. */
const BY_SETTINGS = "default";
/** A start takes a minute or so; one still without an outcome after this long was cut off. */
const CUT_OFF_MS = 10 * 60_000;

/** The counts on offer, and the current one when the file has another. */
const counts = (choices: readonly number[], current: number) =>
  [...new Set([...choices, current])].sort((a, b) => a - b).map((count) => ({ value: String(count), label: `${count} 件` }));

function outcomeOf({ at, outcome, reason }: AutoTry): string {
  if (outcome === "started") return `${timeAgo(at)}：始めました`;
  if (outcome === "failed") return `${timeAgo(at)}：始められませんでした。${reason ?? ""}`;
  return Date.now() - Date.parse(at) > CUT_OFF_MS ? `${timeAgo(at)}：始める途中で止まりました` : "始めているところです";
}

function summaryOf({ startedToday, lastLook }: AutoStatus, { enabled, perDay }: AutoSettings): string {
  const today = `今日は ${startedToday} 件始めました（上限 ${perDay} 件）。`;
  if (lastLook?.error) return `${today}レビュー依頼を確かめられませんでした（${timeAgo(lastLook.at)}）：${lastLook.error}`;
  if (!enabled) return today;
  return `${today}${lastLook ? `レビュー依頼を最後に確かめたのは、${timeAgo(lastLook.at)}です。` : "レビュー依頼は、まだ確かめていません。"}`;
}

/** The settings of the pre-reviews that start on their own, and what they did lately. */
export function AutoPrereviewSettings({ theme }: PluginSurfaceProps) {
  const settings = useSettings(autoSettings);
  const status = useAutoStatus();
  const offered = usePrereviewModels();
  const muted = { color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 };

  if (settings.status !== "ready") {
    return (
      <SettingsSection title={TITLE}>
        <SettingsCard>
          {settings.status === "loading" ? (
            <SettingsRow label="設定">
              <Text style={muted}>読み込み中</Text>
            </SettingsRow>
          ) : (
            <SettingsAction label="設定を読み込めませんでした" error={settings.error} actionLabel="初期の設定に戻す" onPress={() => void settings.reset()} />
          )}
        </SettingsCard>
      </SettingsSection>
    );
  }

  const { values, revision, saving } = settings;
  const save = (change: Partial<AutoSettings>) => void settings.save({ ...values, ...change }, revision);
  // A family Paseo no longer offers gives way to the default, as it does when a pre-review starts.
  const families = modelFamilies(offered);
  const picked = families.find(({ family }) => family === values.family) ?? families[0];
  const effort = effortFits(picked.model, values.effort) ? values.effort : null;
  const repos = status.data?.repos ?? [];

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title={TITLE}>
        <SettingsCard>
          <SettingsSwitch
            label="レビュー依頼が届いたら自動で始める"
            hint="自分に直接届いたレビュー依頼の PR で、古いものから順に始めます。自動で始めるのは PR ごとに初回だけで、新しいコミットのレビューし直しは手動です。下書き、bot の PR、フォークからの PR、もう自分がレビューした PR では始めません。設定を変えると、30 秒ほどあとに依頼を確かめます。"
            value={values.enabled}
            disabled={saving}
            error={settings.saveError}
            onValueChange={(enabled) => save({ enabled })}
          />
          <SettingsSelect
            label="モデル"
            hint="新しい版が出たら、次からその版で始めます。"
            value={picked.family}
            options={families.map(({ family, label, model }) => ({ value: family, label: `${label}（今は ${model.label}）` }))}
            disabled={saving}
            onValueChange={(family) => save({ family })}
          />
          <SettingsSelect
            label="思考"
            hint="設定どおりは、Claude Code の設定（effortLevel）に従います。"
            value={effort ?? BY_SETTINGS}
            options={[{ value: BY_SETTINGS, label: "設定どおり" }, ...picked.model.efforts.map((id) => ({ value: id, label: effortLabel(id) }))]}
            disabled={saving}
            onValueChange={(id) => save({ effort: id === BY_SETTINGS ? null : (id as PrereviewEffort) })}
          />
          <SettingsSelect
            label="同時に動かす数"
            hint="手で始めた事前レビューも数えます。"
            value={String(values.atOnce)}
            options={counts(AT_ONCE_CHOICES, values.atOnce)}
            disabled={saving}
            onValueChange={(count) => save({ atOnce: Number(count) })}
          />
          <SettingsSelect
            label="1 日に始める数"
            hint="自動で始めたものだけを数え、日付が変わると数え直します。"
            value={String(values.perDay)}
            options={counts(PER_DAY_CHOICES, values.perDay)}
            disabled={saving}
            onValueChange={(count) => save({ perDay: Number(count) })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="自動で始めるリポジトリ">
        <SettingsCard>
          {repos.map((repo) => {
            const key = repo.toLowerCase();
            const others = values.leftOut.filter((entry) => entry !== key);
            return (
              <SettingsSwitch
                key={key}
                label={repo}
                value={others.length === values.leftOut.length}
                disabled={saving}
                onValueChange={(on) => save({ leftOut: on ? others : [...others, key] })}
              />
            );
          })}
          <SettingsRow
            label={repos.length > 0 ? "あとから足したリポジトリ" : "リポジトリ"}
            hint={
              repos.length > 0
                ? "clone して Paseo のプロジェクトにすると、最初から自動で始める側に入ります。"
                : status.isPending
                  ? "読み込み中"
                  : "GitHub のリポジトリを clone した Paseo のプロジェクトがありません。"
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="自動で始めた記録">
        <SettingsCard>
          <SettingsRow
            label="今日"
            hint={status.data ? summaryOf(status.data, values) : status.isPending ? "読み込み中" : undefined}
            error={status.isError ? errorText(status.error) : null}
          />
          {(status.data?.tries ?? []).map((entry) => (
            <SettingsRow key={`${entry.at} ${entry.number}`} label={`${repoName(entry)} #${entry.number}`} hint={outcomeOf(entry)} />
          ))}
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
