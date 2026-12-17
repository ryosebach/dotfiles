import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import { usePrList } from "./queries";

/** The "PR" row in the sidebar, with the number of open review requests. */
export function PrSidebarItem({ theme, currentScreen, openScreen }: PluginSidebarItemProps) {
  const list = usePrList();
  const requests = list.data?.reviewRequested.length ?? 0;
  return (
    <SidebarRow
      icon="GitPullRequest"
      label="PR"
      active={currentScreen !== null}
      onPress={() => openScreen({ screenId: "prs" })}
      trailing={
        requests > 0 ? (
          <Text
            accessibilityLabel={`レビュー依頼 ${requests} 件`}
            style={{ color: theme.colors.statusWarning, fontSize: theme.fontSize?.sm ?? 12, fontWeight: "700" }}
          >
            {String(requests)}
          </Text>
        ) : undefined
      }
    />
  );
}
