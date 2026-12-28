import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, Shortcut } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ActionSpec } from "./actions";
import { stateTone } from "./palette";
import type { Undo } from "./use-board";
import { watchHover } from "./web";

type Theme = PluginWorkspacePanelProps["theme"];

/** How long the bar stays after the tick, or after the pointer leaves it, in milliseconds. */
const STAYS = 10_000;

/**
 * A bar under a page's jobs that names what the user just ticked done and puts it back when asked: a
 * job leaves its place as it is ticked, so a wrong tick is out of sight at once. It offers only the
 * jobs that are still done by the user's tick, and goes when none is, as when an agent changes them
 * or they are put back elsewhere. Once they are put back, it offers those ticked before them. It
 * stays while the pointer is on it, so that it does not go from under a press, which would land on
 * the job behind.
 */
export function UndoBar({
  undo,
  onUndo = undo.undo,
  theme,
  padding,
  shortcut,
}: {
  undo: Undo;
  /** Puts the jobs back, where a page does more than that. */
  onUndo?: () => void;
  theme: Theme;
  /** The page's padding, which the bar keeps around itself. */
  padding: number;
  /** The action whose keys do the same, to show them. */
  shortcut?: ActionSpec;
}) {
  const { jobs, pending, clear } = undo;
  const box = useRef<View>(null);
  const [held, setHeld] = useState(false);
  const shown = jobs.length > 0;
  useEffect(() => {
    if (!shown) return;
    const stop = watchHover(
      box.current,
      () => setHeld(true),
      () => setHeld(false),
    );
    // A bar that goes from under the pointer is not told that the pointer left it.
    return () => {
      stop();
      setHeld(false);
    };
  }, [shown]);
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(clear, STAYS);
    return () => clearTimeout(timer);
  }, [jobs, held, clear]);
  const tone = useMemo(() => stateTone("done", theme.colors), [theme]);
  if (!shown) return null;
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  const one = jobs.length === 1 ? jobs[0] : null;
  return (
    <View style={{ alignItems: "center", paddingHorizontal: padding, paddingBottom: padding, paddingTop: 8 }}>
      <View
        ref={box}
        accessibilityLiveRegion="polite"
        style={{
          width: "100%",
          maxWidth: 560,
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingVertical: 8,
          paddingHorizontal: 12,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: tone.border,
          backgroundColor: theme.colors.surface2,
        }}
      >
        <Icon name="CircleCheck" size={18} color={tone.label} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: base, fontWeight: "600" }}>完了にしました</Text>
          <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: small }}>
            {one ? `#${one.id} ${one.title}` : `${jobs.length} 件：${jobs.map((job) => job.title).join("、")}`}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={one ? `ジョブ ${one.id} の完了を元に戻す` : `${jobs.length} 件の完了を元に戻す`}
          accessibilityState={{ disabled: pending }}
          disabled={pending}
          onPress={onUndo}
          hitSlop={6}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            opacity: pending ? 0.5 : 1,
          }}
        >
          <Icon name="Undo2" size={16} color={theme.colors.foreground} />
          <Text style={{ color: theme.colors.foreground, fontSize: base, fontWeight: "600" }}>元に戻す</Text>
          {shortcut ? <Shortcut action={shortcut.id} /> : null}
        </Pressable>
      </View>
    </View>
  );
}
