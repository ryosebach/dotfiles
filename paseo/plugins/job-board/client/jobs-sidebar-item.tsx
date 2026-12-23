import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Text, View } from "react-native";
import { OVERVIEW_SCREEN } from "./overview";
import { stateTone } from "./palette";
import { useJobTotals } from "./use-board";

/**
 * The sidebar row that opens the overview of every workspace's jobs. Beside it, the count of jobs
 * that wait on the user, in the color of a decision when some wait on one.
 */
export function JobsSidebarItem({ theme, currentScreen, openScreen }: PluginSidebarItemProps) {
  const totals = useJobTotals();
  const needsYou = totals["needs-you"];
  const waiting = needsYou + totals["to-check"];
  const tone = useMemo(() => stateTone(needsYou > 0 ? "needs-you" : "to-check", theme.colors), [needsYou, theme]);
  return (
    <SidebarRow
      icon="ListTodo"
      active={currentScreen?.screenId === OVERVIEW_SCREEN}
      onPress={() => openScreen({ screenId: OVERVIEW_SCREEN })}
      trailing={
        waiting > 0 ? (
          <View
            accessible
            accessibilityLabel={`あなたを待っているジョブ ${waiting} 件`}
            style={{
              minWidth: 20,
              paddingHorizontal: 6,
              paddingVertical: 1,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: tone.border,
              backgroundColor: tone.background,
              alignItems: "center",
            }}
          >
            <Text style={{ color: tone.label, fontSize: theme.fontSize?.sm ?? 12, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
              {waiting}
            </Text>
          </View>
        ) : null
      }
    />
  );
}
