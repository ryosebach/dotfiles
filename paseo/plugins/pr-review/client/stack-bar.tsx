import { Icon, Shortcut } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { Stack } from "../shared/contracts";
import { ACTIONS } from "./actions";
import { MONOSPACE, badgeColors, buttonColors } from "./palette";
import type { Theme } from "./parts";

/**
 * The stack a pull request is part of, from its base branch on, first layer first. Each layer opens
 * with a press; Shift+J goes to the next layer and Shift+K to the one before, as J and K do in the
 * list.
 */
export function StackBar({ theme, stack, position, onOpen }: { theme: Theme; stack: Stack; position: number | null; onOpen: (number: number) => void }) {
  const small = theme.fontSize?.sm ?? 12;
  const muted = { color: theme.colors.foregroundMuted, fontSize: small };
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      <Icon name="Layers" size={14} color={theme.colors.foregroundMuted} />
      <Text style={muted}>{`Stack（${stack.size} PR）`}</Text>
      <Text style={{ ...muted, fontFamily: MONOSPACE }}>{stack.baseRef}</Text>
      {stack.entries.map((entry) => {
        const current = entry.position === position;
        const merged = entry.state === "MERGED";
        const closed = entry.state === "CLOSED";
        return (
          <View key={entry.number} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text style={muted}>›</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${entry.position} 層目 #${entry.number} ${entry.title}${merged ? "（マージ済み）" : closed ? "（クローズ）" : ""}${entry.approvedByMe ? "（承認済み）" : ""}`}
              accessibilityState={{ selected: current }}
              disabled={current}
              onPress={() => onOpen(entry.number)}
              hitSlop={4}
              style={({ pressed }) => {
                const colors = buttonColors(theme.colors, current, pressed);
                return {
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: current ? colors.border : theme.colors.border,
                  backgroundColor: current ? colors.background : "transparent",
                };
              }}
            >
              {merged ? <Icon name="GitMerge" size={12} color={badgeColors(theme.colors, "merged").text} /> : null}
              {/* A layer the user approved needs no more reading. */}
              {entry.approvedByMe && !merged ? <Icon name="CircleCheck" size={12} color={theme.colors.statusSuccess} /> : null}
              <Text style={{ color: current ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: small, opacity: merged || closed ? 0.6 : 1 }}>
                {`${entry.position} #${entry.number}`}
              </Text>
            </Pressable>
          </View>
        );
      })}
      {position !== null ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginLeft: 6 }}>
          <StepHint theme={theme} action={ACTIONS.stackPrevious.id} label="前の PR" />
          <StepHint theme={theme} action={ACTIONS.stackNext.id} label="次の PR" />
        </View>
      ) : null}
    </View>
  );
}

function StepHint({ theme, action, label }: { theme: Theme; action: string; label: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Shortcut action={action} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>{label}</Text>
    </View>
  );
}
