import { useActionHandler, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Shortcut } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import type { ActionSpec } from "./actions";
import { keyHeld } from "./web";

/** What a handler returns to leave its key to whatever else takes it, such as the field the user types in. */
export const LEAVE = { handled: false } as const;

/**
 * Answers an action's keys while it is drawn. A key held down acts once, unless it `holds`, as those
 * that move the cursor do. A component rather than a hook, so that a list can draw one per key, and a
 * dialog draw it inside itself: keys of what lies under a dialog do not reach it.
 */
export function Key({ action, run, holds = false }: { action: ActionSpec; run: () => void | typeof LEAVE; holds?: boolean }) {
  useActionHandler(action.id, () => (keyHeld() && !holds ? undefined : run()));
  return null;
}

/** An action's keys on a button filled with the accent colour, where their grey could not be read without a ground of its own. */
export function KeysOnFill({ action, theme }: { action: ActionSpec; theme: PluginScreenProps["theme"] }) {
  return (
    <View style={{ borderRadius: 6, backgroundColor: theme.colors.surface0 }}>
      <Shortcut action={action.id} />
    </View>
  );
}

/** Keys and what they do, as Paseo draws keys; nothing for the keys where there is no keyboard. */
export function KeyHint({
  actions,
  children,
  theme,
  dimmed = false,
}: {
  actions: readonly ActionSpec[];
  children: ReactNode;
  theme: PluginScreenProps["theme"];
  /** True while the keys would do nothing. */
  dimmed?: boolean;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, opacity: dimmed ? 0.4 : 1 }}>
      {actions.map((action) => (
        <Shortcut key={action.id} action={action.id} />
      ))}
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>{children}</Text>
    </View>
  );
}
