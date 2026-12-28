import { useActionScope, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, Shortcut, TextInput } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Pressable, Text, View, type TextInput as NativeTextInput } from "react-native";
import { addDays, dayLabel, nextMonday, parseDay } from "../shared/day";
import { ACTIONS, SCOPES, type ActionSpec } from "./actions";
import { Key } from "./keys";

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

/** The keys of the days offered, in their order. */
const DAY_KEYS: readonly ActionSpec[] = [ACTIONS.dayFirst, ACTIONS.daySecond, ACTIONS.dayThird];

/**
 * Days to put a job off until, one press each, and a field for any other: "1/5" and Enter. With
 * `keys`, each also has a key, which it shows.
 */
export function DayPicker({
  theme,
  today,
  onPick,
  disabled = false,
  keys = false,
}: {
  theme: Theme;
  today: string;
  onPick: (day: string) => void;
  disabled?: boolean;
  keys?: boolean;
}) {
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const field = useRef<NativeTextInput>(null);
  const small = theme.fontSize?.sm ?? 12;
  const written = parseDay(text, today);
  const wrong = text.trim() !== "" && written === null && !focused;
  const pick = (day: string | null) => {
    if (day && !disabled) onPick(day);
  };
  const days = offered(today).map((option, index) => ({ ...option, action: DAY_KEYS[index] }));
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      {keys ? (
        <>
          <DayScope />
          {days.map(({ day, action }) => (
            <Key key={action.id} action={action} run={() => pick(day)} />
          ))}
          <Key action={ACTIONS.dayWritten} run={() => field.current?.focus()} />
        </>
      ) : null}
      {days.map(({ label, day, action }) => (
        <SmallButton
          key={day}
          theme={theme}
          label={`${label} ${dayLabel(day, today)}`}
          disabled={disabled}
          shortcut={keys ? action : undefined}
          onPress={() => pick(day)}
        />
      ))}
      {keys ? <Shortcut action={ACTIONS.dayWritten.id} /> : null}
      <TextInput
        ref={field}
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

/** Turns the keys of the days on. Activated last, they come before the page's, which has the same digits. */
function DayScope() {
  useActionScope(SCOPES.days);
  return null;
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
  shortcut,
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
  /** The action whose keys do the same, to show them. */
  shortcut?: ActionSpec;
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
      {shortcut ? <Shortcut action={shortcut.id} /> : null}
    </Pressable>
  );
}
