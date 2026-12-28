import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { addDays, dayLabel, nextMonday, parseDay } from "../shared/day";

type Theme = PluginWorkspacePanelProps["theme"];

/** The days offered for putting a job off: tomorrow, the next Monday, and two weeks from now. */
function offered(today: string): { label: string; day: string }[] {
  const days = [
    { label: "明日", day: addDays(today, 1) },
    { label: "次の月曜", day: nextMonday(today) },
    { label: "2 週間後", day: addDays(today, 14) },
  ];
  return days.filter((option, index) => days.findIndex((other) => other.day === option.day) === index);
}

/** Days to put a job off until, one press each, and a field for any other: "1/5" and Enter. */
export function DayPicker({ theme, today, onPick, disabled = false }: { theme: Theme; today: string; onPick: (day: string) => void; disabled?: boolean }) {
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const small = theme.fontSize?.sm ?? 12;
  const written = parseDay(text, today);
  const wrong = text.trim() !== "" && written === null && !focused;
  const pick = (day: string | null) => {
    if (day && !disabled) onPick(day);
  };
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      {offered(today).map((option) => (
        <SmallButton key={option.day} theme={theme} label={`${option.label} ${dayLabel(option.day, today)}`} disabled={disabled} onPress={() => pick(option.day)} />
      ))}
      <TextInput
        value={text}
        onChangeText={setText}
        onSubmitEditing={() => pick(written)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        editable={!disabled}
        placeholder="1/5"
        placeholderTextColor={theme.colors.foregroundMuted}
        accessibilityLabel="あとでにする日付（月/日）"
        maxLength={12}
        style={{
          width: 84,
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: wrong ? theme.colors.statusDanger : focused ? theme.colors.accent : theme.colors.border,
          backgroundColor: theme.colors.surface0,
          color: theme.colors.foreground,
          fontSize: small,
          outlineWidth: 0,
        }}
      />
      {written ? (
        <SmallButton theme={theme} label={`${dayLabel(written, today)}にする`} disabled={disabled} strong onPress={() => pick(written)} />
      ) : wrong ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: small }}>明日からの日付を「1/5」のように</Text>
      ) : null}
    </View>
  );
}

/** A small button of a row under a card. `strong` marks the one that is likely meant. */
export function SmallButton({
  theme,
  label,
  onPress,
  accessibilityLabel,
  icon,
  disabled = false,
  strong = false,
  expanded,
}: {
  theme: Theme;
  label: string;
  onPress: () => void;
  accessibilityLabel?: string;
  icon?: string;
  disabled?: boolean;
  strong?: boolean;
  /** Whether what the button opens is open; left out for a button that opens nothing. */
  expanded?: boolean;
}) {
  const small = theme.fontSize?.sm ?? 12;
  const color = strong ? theme.colors.accentForeground : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, expanded }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={3}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: strong || expanded ? theme.colors.accent : theme.colors.border,
        backgroundColor: strong ? theme.colors.accent : theme.colors.surface0,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {icon ? <Icon name={icon} size={12} color={color} /> : null}
      <Text style={{ color, fontSize: small, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}
