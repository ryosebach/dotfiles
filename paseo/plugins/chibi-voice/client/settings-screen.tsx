import { type PluginClientContext, type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  AUTOPLAY_MODES,
  type AutoplayMode,
  autoplayStatusRpc,
  currentPlaceRpc,
  DEFAULT_VOICE,
  listVoicesRpc,
  SAMPLE_TEXT,
  SPEEDS,
  synthesizeRpc,
  type VoiceSettings,
  voiceSettings,
} from "../shared/speech";

type Speed = (typeof SPEEDS)[number];

const SPEED_OPTIONS = SPEEDS.map((value) => ({ value, label: value === "1.0" ? "1.0（ふつう）" : value }));

const AUTOPLAY_LABELS: Record<AutoplayMode, string> = {
  off: "しない（押したときだけ鳴らす）",
  bluetooth: "Bluetooth のイヤホンのとき",
  "bluetooth-or-home": "Bluetooth のイヤホンのときか、家にいるとき",
};
const AUTOPLAY_OPTIONS = AUTOPLAY_MODES.map((value) => ({ value, label: AUTOPLAY_LABELS[value] }));

const TRANSPORT_LABELS: Record<string, string> = {
  bluetooth: "Bluetooth",
  builtin: "内蔵",
  usb: "USB",
  hdmi: "HDMI",
  displayport: "DisplayPort",
  airplay: "AirPlay",
};

/** A list typed into one line: items separated by commas or spaces, without repeats. */
function parseList(text: string): string[] {
  return [...new Set(text.split(/[\s,、]+/).map((item) => item.trim()).filter(Boolean))];
}

/** A one-line list setting with a save button that shows once it has been edited. */
function ListSetting({
  label,
  hint,
  value,
  disabled,
  onSave,
}: {
  label: string;
  hint: string;
  value: readonly string[];
  disabled: boolean;
  onSave: (items: string[]) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <>
      <SettingsInput label={label} hint={hint} initialValue={value.join(", ")} onChangeText={setDraft} disabled={disabled} />
      {draft !== null ? (
        <SettingsAction
          label={label}
          actionLabel="保存"
          disabled={disabled}
          onPress={() => void onSave(parseList(draft)).then((saved) => saved && setDraft(null))}
        />
      ) : null}
    </>
  );
}

/** Speaks the sample sentence on this device in the saved voice and speed, for choosing a voice by ear. */
function TrySample({ client, disabled }: { client: PluginClientContext; disabled: boolean }) {
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function play() {
    setPlaying(true);
    setError(null);
    try {
      const { base64, mimeType } = await client.rpc(synthesizeRpc, { text: SAMPLE_TEXT });
      await client.playAudio({ base64, mimeType });
    } catch (failure) {
      setError(`鳴らせませんでした：${failure instanceof Error ? failure.message : String(failure)}`);
    } finally {
      setPlaying(false);
    }
  }

  return (
    <SettingsAction
      label="試し聞き"
      hint="いまの声と速さで、試しの文をこの端末で鳴らします。"
      actionLabel={playing ? "再生中" : "聞く"}
      disabled={disabled || playing}
      onPress={() => void play()}
      error={error}
    />
  );
}

/** The settings screen. It is made from the client context because playAudio lives there, not in a hook. */
export function makeVoiceSettingsScreen(client: PluginClientContext) {
  return function VoiceSettingsScreen(props: PluginSurfaceProps) {
    return <VoiceSettingsForm {...props} client={client} />;
  };
}

function VoiceSettingsForm({ theme, client }: PluginSurfaceProps & { client: PluginClientContext }) {
  const settings = useSettings(voiceSettings);
  const fetchVoices = useRpc(listVoicesRpc);
  const fetchStatus = useRpc(autoplayStatusRpc);
  const fetchPlace = useRpc(currentPlaceRpc);
  const status = useQuery({ queryKey: ["chibi-voice", "autoplay-status"], queryFn: () => fetchStatus({}) });
  const voices = useQuery({ queryKey: ["chibi-voice", "voices"], queryFn: () => fetchVoices({}) });
  const [notice, setNotice] = useState<string | null>(null);

  if (settings.status !== "ready") {
    return (
      <SettingsSection title="読み上げ">
        <SettingsCard>
          <SettingsRow
            label="設定"
            error={settings.status === "error" || settings.status === "invalid" ? settings.error : null}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 }}>
              {settings.status === "loading" ? "読み込み中…" : "読み込めませんでした"}
            </Text>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    );
  }

  const { values, revision, saving } = settings;
  const save = (next: Partial<VoiceSettings>) => settings.save({ ...values, ...next }, revision);

  async function registerHome() {
    setNotice(null);
    try {
      const { router } = await fetchPlace({});
      if (!router) setNotice("いまつながっているルーターを見分けられませんでした。");
      else if (values.homeRouters.includes(router)) setNotice("いまの場所は、もう家として登録してあります。");
      else if (await save({ homeRouters: [...values.homeRouters, router] })) setNotice("いまの場所を家として登録しました。");
      void status.refetch();
    } catch (error) {
      setNotice(`登録できませんでした：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const voiceOptions = (voices.data?.voices ?? []).map((name) => ({
    value: name,
    label: name === DEFAULT_VOICE ? `${name}（内蔵）` : name,
  }));
  if (!voiceOptions.some(({ value }) => value === values.voice)) {
    voiceOptions.unshift({ value: values.voice, label: voices.data ? `${values.voice}（ファイルがありません）` : values.voice });
  }

  const now = status.data;
  const output = now?.output ? `${now.output.name}（${TRANSPORT_LABELS[now.output.transport] ?? now.output.transport}）` : "不明";
  const home = now?.atHome === null || now?.atHome === undefined ? "家が未登録" : now.atHome ? "家にいる" : "家ではない";
  const mic =
    now && now.microphoneApps.length > 0 ? now.microphoneApps.map((app) => `${app.name}（${app.bundle}）`).join("、") : "なし";

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title="読み上げ">
        <SettingsCard>
          <SettingsSelect
            label="声"
            hint={`プラグインのフォルダの models/voices/ に chibi-tts の声のファイル（.gguf）を置くと、ここに出ます。ファイルがなくなった声を選んでいるときは ${DEFAULT_VOICE} で読みます。`}
            value={values.voice}
            options={voiceOptions}
            disabled={saving}
            error={voices.error ? `声の一覧を読めませんでした：${voices.error.message}` : null}
            onValueChange={(voice) => void save({ voice })}
          />
          <TrySample client={client} disabled={saving} />
          <SettingsSelect<Speed>
            label="話す速さ"
            hint="1.2 で約 16% 短くなります。"
            value={values.speed}
            options={SPEED_OPTIONS}
            disabled={saving}
            error={settings.saveError}
            onValueChange={(speed) => void save({ speed })}
          />
          <ListSetting
            label="read_aloud を渡すフォルダ"
            hint="このフォルダか、その下で動くエージェントに read_aloud ツールを渡します。~/ で始めてもかまいません。変えたあと、いま開いているエージェントにも効かせるには、Plugins の画面でこのプラグインを読み込み直してください。"
            value={values.toolFolders}
            disabled={saving}
            onSave={(toolFolders) => save({ toolFolders })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="自動再生（daemon の Mac）">
        <SettingsCard>
          <SettingsSelect<AutoplayMode>
            label="自動で鳴らす"
            hint="エージェントが行を出したとき、条件がそろえば daemon の Mac で自動で鳴らします。会議アプリがマイクを使っているあいだは鳴らしません。押して聞く再生ボタンは、いつでも使えます。"
            value={values.autoplay}
            options={AUTOPLAY_OPTIONS}
            disabled={saving}
            onValueChange={(autoplay) => void save({ autoplay })}
          />
          <SettingsAction
            label="家"
            hint={`いまつながっているルーターを家として覚えます。登録：${values.homeRouters.length} か所`}
            actionLabel="いまの場所を登録"
            disabled={saving}
            onPress={() => void registerHome()}
            error={notice}
          />
          {values.homeRouters.length > 0 ? (
            <SettingsAction
              label="家の登録"
              actionLabel="すべて消す"
              disabled={saving}
              onPress={() => {
                setNotice(null);
                void save({ homeRouters: [] }).then(() => status.refetch());
              }}
            />
          ) : null}
          <SettingsAction
            label="いまの状態"
            hint={
              status.isLoading
                ? "確かめています…"
                : now?.error
                  ? `確かめられませんでした：${now.error}`
                  : `出力先：${output}　${home}　マイクを使っているアプリ：${mic}`
            }
            actionLabel="更新"
            onPress={() => void status.refetch()}
          />
          <ListSetting
            label="会議とみなすアプリ"
            hint="このアプリがマイクを使っているあいだは自動で鳴らしません。bundle ID を書きます（helper も含めて合います）。会議に使うブラウザを足すときは、会議中に「いまの状態」に出る bundle ID を写してください。"
            value={values.meetingApps}
            disabled={saving}
            onSave={(meetingApps) => save({ meetingApps })}
          />
          <ListSetting
            label="終わるまで待つアプリ（音声入力）"
            hint="このアプリがマイクを使っているあいだは、終わるのを待ってから鳴らします（1 分まで）。ここにも会議にもないアプリ（雑談の通話など）がマイクを使っていても、気にせず鳴らします。"
            value={values.dictationApps}
            disabled={saving}
            onSave={(dictationApps) => save({ dictationApps })}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
