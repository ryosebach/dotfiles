import type { PluginClientContext, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { z } from "zod";
import { type speechRowSchema, synthesizeRpc } from "../shared/speech";

type Props = PluginTimelineItemProps<z.output<typeof speechRowSchema>>;
type Phase = { kind: "idle" } | { kind: "preparing" } | { kind: "playing" } | { kind: "failed"; message: string };

/** What the daemon did about playing the row on the Mac by itself. */
const AUTOPLAY_ICONS = { played: "Volume2", waiting: "Hourglass", skipped: "VolumeX" } as const;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The row's component. It is made from the client context because playAudio lives there, not in a hook.
 * Sound starts only from the button's onPress: no effect, mount or re-render plays anything.
 */
export function makeSpeechRow(client: PluginClientContext) {
  return function SpeechRow({ item, theme, layout }: Props) {
    const [phase, setPhase] = useState<Phase>({ kind: "idle" });
    const running = useRef(false);
    const mounted = useRef(true);
    useEffect(
      () => () => {
        mounted.current = false;
      },
      [],
    );

    const { text, autoplay } = item.data;
    const play = useCallback(async () => {
      if (running.current) return;
      if (typeof client.playAudio !== "function") {
        setPhase({ kind: "failed", message: "この Paseo のアプリでは音を鳴らせません。アプリを更新してください。" });
        return;
      }
      running.current = true;
      setPhase({ kind: "preparing" });
      try {
        const audio = await client.rpc(synthesizeRpc, { text });
        if (mounted.current) setPhase({ kind: "playing" });
        await client.playAudio({ base64: audio.base64, mimeType: audio.mimeType });
        if (mounted.current) setPhase({ kind: "idle" });
      } catch (error) {
        if (mounted.current) setPhase({ kind: "failed", message: describe(error) });
      } finally {
        running.current = false;
      }
    }, [text]);

    const busy = phase.kind === "preparing" || phase.kind === "playing";
    const fontSize = theme.fontSize?.base ?? 14;
    const smallSize = theme.fontSize?.sm ?? 13;
    const styles = useMemo(
      () => ({
        card: {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
          borderWidth: 1,
          borderRadius: 10,
          paddingVertical: layout.compact ? 10 : 12,
          paddingHorizontal: layout.compact ? 12 : 14,
          gap: 8,
        },
        header: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
        label: { color: theme.colors.foregroundMuted, fontSize: smallSize, fontWeight: "600" as const, flex: 1 },
        button: {
          flexDirection: "row" as const,
          alignItems: "center" as const,
          gap: 6,
          paddingVertical: 6,
          paddingHorizontal: 12,
          borderRadius: 8,
          backgroundColor: busy ? theme.colors.surface2 : theme.colors.accent,
        },
        buttonText: {
          color: busy ? theme.colors.foregroundMuted : theme.colors.accentForeground,
          fontSize: smallSize,
          fontWeight: "600" as const,
        },
        text: { color: theme.colors.foreground, fontSize, lineHeight: Math.round(fontSize * 1.6) },
        status: { color: theme.colors.foregroundMuted, fontSize: smallSize },
        autoplay: { flexDirection: "row" as const, alignItems: "center" as const, gap: 6 },
        autoplayNote: { color: theme.colors.foregroundMuted, fontSize: smallSize, flexShrink: 1 },
        error: { color: theme.colors.statusDanger, fontSize: smallSize },
      }),
      [theme, layout.compact, busy, fontSize, smallSize],
    );

    const buttonLabel = phase.kind === "preparing" ? "準備中" : phase.kind === "playing" ? "再生中" : "再生";
    const buttonIcon = phase.kind === "preparing" ? "Hourglass" : phase.kind === "playing" ? "AudioLines" : "Play";
    return (
      <View style={styles.card}>
        <View style={styles.header}>
          <Icon name="Volume2" size={16} color={theme.colors.foregroundMuted} />
          <Text style={styles.label}>読み上げ（mio）</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={busy ? `読み上げを${buttonLabel}` : "読み上げを再生"}
            accessibilityState={{ disabled: busy, busy }}
            disabled={busy}
            onPress={() => void play()}
            style={styles.button}
          >
            <Icon name={buttonIcon} size={14} color={styles.buttonText.color} />
            <Text style={styles.buttonText}>{buttonLabel}</Text>
          </Pressable>
        </View>
        <Text selectable style={styles.text}>
          {text}
        </Text>
        {autoplay ? (
          <View style={styles.autoplay}>
            <Icon name={AUTOPLAY_ICONS[autoplay.state]} size={13} color={theme.colors.foregroundMuted} />
            <Text style={styles.autoplayNote}>{autoplay.note}</Text>
          </View>
        ) : null}
        {phase.kind === "preparing" ? <Text style={styles.status}>音声を作っています…</Text> : null}
        {phase.kind === "failed" ? <Text style={styles.error}>鳴らせませんでした：{phase.message}</Text> : null}
      </View>
    );
  };
}
