import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";

/** Why the AI put a job where it stands in the day's plan, behind the AI's mark. */
export function Reason({ text, theme }: { text: string; theme: PluginScreenProps["theme"] }) {
  const small = theme.fontSize?.sm ?? 12;
  const line = small + 5;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 4, flexShrink: 1, minWidth: 0 }}>
      <View style={{ height: line, justifyContent: "center" }}>
        <Icon name="Sparkles" size={12} color={theme.colors.accent} />
      </View>
      <Text style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: small, lineHeight: line }}>{text}</Text>
    </View>
  );
}
