import { openExternalUrl, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Shortcut } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View, type NativeSyntheticEvent, type TextInputKeyPressEventData } from "react-native";
import type { BadgeSpec } from "./labels";
import { badgeColors, buttonColors, focusRingColor } from "./palette";

export type Theme = PluginScreenProps["theme"];

export function Badge({ theme, spec }: { theme: Theme; spec: BadgeSpec }) {
  const colors = badgeColors(theme.colors, spec.tone);
  const size = theme.fontSize?.sm ?? 12;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 7,
        paddingVertical: 1,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.background,
      }}
    >
      <Icon name={spec.icon} size={size} color={colors.text} />
      <Text style={{ color: colors.text, fontSize: size, fontWeight: "600" }}>{spec.label}</Text>
    </View>
  );
}

export function Button({
  theme,
  icon,
  label,
  onPress,
  disabled = false,
  active = false,
  shortcut,
  hint,
}: {
  theme: Theme;
  icon: string;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  active?: boolean;
  /** An action of this plugin whose keys are drawn beside the label. */
  shortcut?: string;
  /** A key that is not a plugin action, such as Enter in a comment box, drawn the same way. */
  hint?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => {
        const colors = buttonColors(theme.colors, active, pressed);
        return {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.background,
          opacity: disabled ? 0.5 : 1,
        };
      }}
    >
      <Icon name={icon} size={15} color={theme.colors.foreground} />
      <Text style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.sm ?? 13, fontWeight: active ? "600" : "400" }}>{label}</Text>
      {shortcut ? <Shortcut action={shortcut} /> : null}
      {hint ? <KeyHint theme={theme} text={hint} /> : null}
    </Pressable>
  );
}

function KeyHint({ theme, text }: { theme: Theme; text: string }) {
  return (
    <View
      style={{
        paddingHorizontal: 5,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: (theme.fontSize?.sm ?? 12) - 1 }}>{text}</Text>
    </View>
  );
}

/**
 * Focus for a text field drawn on the box around it. The browser's own ring sits on the inner field
 * and spills over a rounded box, so FIELD_RESET turns it off and the box's border changes instead.
 */
export function useFieldFocus(theme: Theme) {
  const [focused, setFocused] = useState(false);
  return {
    focused,
    borderColor: focused ? focusRingColor(theme.colors) : theme.colors.border,
    focusProps: { onFocus: () => setFocused(true), onBlur: () => setFocused(false) },
  };
}

export const FIELD_RESET = { outlineWidth: 0 } as const;

/** True for Esc, but not for the Esc that cancels a Japanese input conversion. */
export function isPlainEscape(event: NativeSyntheticEvent<TextInputKeyPressEventData>): boolean {
  const key = event.nativeEvent as TextInputKeyPressEventData & { isComposing?: boolean; keyCode?: number };
  return key.key === "Escape" && !key.isComposing && key.keyCode !== 229;
}

/** Alt+Enter (Option+Enter on a Mac) in a text field, not while a Japanese input conversion is open. */
export function isAltEnter(event: NativeSyntheticEvent<TextInputKeyPressEventData>): boolean {
  const key = event.nativeEvent as TextInputKeyPressEventData & { altKey?: boolean; isComposing?: boolean; keyCode?: number };
  return key.key === "Enter" && key.altKey === true && !key.isComposing && key.keyCode !== 229;
}

/** Cmd+G (Ctrl+G off a Mac) in a text field, GitHub's key for a suggested change. */
export function isSuggestKey(event: NativeSyntheticEvent<TextInputKeyPressEventData>): boolean {
  const key = event.nativeEvent as TextInputKeyPressEventData & { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; isComposing?: boolean };
  return key.key.toLowerCase() === "g" && key.metaKey !== key.ctrlKey && !key.altKey && !key.shiftKey && !key.isComposing;
}

/** Cmd+Enter (Ctrl+Enter off a Mac) in a text field, the key that publishes, as in the submit dialog. */
export function isCmdEnter(event: NativeSyntheticEvent<TextInputKeyPressEventData>): boolean {
  const key = event.nativeEvent as TextInputKeyPressEventData & { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; isComposing?: boolean; keyCode?: number };
  return key.key === "Enter" && key.metaKey !== key.ctrlKey && !key.altKey && !key.shiftKey && !key.isComposing && key.keyCode !== 229;
}

/** Opens a GitHub page in the browser. A link that cannot open does nothing. */
export function openOnGitHub(url: string): void {
  void openExternalUrl(url).catch(() => undefined);
}

export function Message({ theme, text, icon = "CircleAlert" }: { theme: Theme; text: string; icon?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 12 }}>
      <Icon name={icon} size={16} color={theme.colors.foregroundMuted} />
      <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.base ?? 14, lineHeight: 20 }}>
        {text}
      </Text>
    </View>
  );
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
