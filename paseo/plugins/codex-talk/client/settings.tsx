import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { Text } from "react-native";
import { pictureModels, pictureSettings } from "../shared/models";

export function PictureSettings({ theme }: PluginSurfaceProps) {
  const settings = useSettings(pictureSettings);
  const list = useRpc(pictureModels);
  const models = useQuery({ queryKey: ["codex-talk", "models"], queryFn: () => list({}), retry: false });
  const muted = { color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 };
  const selected = settings.status === "ready" ? settings.values.model : null;
  const options = [{ value: "@default", label: "Codex の既定" },
    ...(models.data ?? []).map(model => ({ value: model, label: model }))];
  if (selected && !models.data?.includes(selected)) {
    options.push({ value: selected, label: selected + (models.data ? "（一覧にありません）" : "") });
  }
  return <SettingsSection title="画面共有と画像の読み取り">
    <SettingsCard>
      {settings.status === "ready" ?
        <>
        <SettingsSwitch label="通話開始時に画面の文字を共有" value={settings.values.shareText}
          disabled={settings.saving} hint="PR では画面外を含む差分を OpenAI に送り、行やコメントは「ここ」と指すかボタンで送ります。ほかの画面は表示中の抜粋を送ります。画像は自動で送りません。"
          onValueChange={shareText => void settings.save({ ...settings.values, shareText }, settings.revision)} />
        <SettingsSelect label="画像を読み取るモデル" value={selected ?? "@default"} options={options}
          disabled={settings.saving} error={settings.saveError}
          hint="次の画像から適用します。音声の会話や通常のチャットのモデルは変わりません。使用モデルと所要時間は通話バーとプラグインのログに表示します。"
          onValueChange={value => void settings.save({ ...settings.values, model: value === "@default" ? null : value }, settings.revision)} />
        </>
        : settings.status === "loading" ? <SettingsRow label="設定"><Text style={muted}>読み込み中</Text></SettingsRow>
        : <SettingsAction label="設定を読み込めません" error={settings.error} actionLabel="既定に戻す" onPress={() => void settings.reset()} />}
      {models.isLoading && <SettingsRow label="Codex"><Text style={muted}>画像対応モデルを確認中</Text></SettingsRow>}
      {(models.isError || models.data?.length === 0) &&
        <SettingsAction label="画像対応モデルの一覧を取得できません" actionLabel="再試行" onPress={() => void models.refetch()} />}
    </SettingsCard>
  </SettingsSection>;
}
