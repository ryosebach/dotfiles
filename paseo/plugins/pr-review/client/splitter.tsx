import { useMemo, useRef, useState } from "react";
import { PanResponder, View, type ViewStyle } from "react-native";
import { focusRingColor } from "./palette";
import type { Theme } from "./parts";
import { pointerUi } from "./web";

/** CSS for the web: no text selection while dragging, and the resize cursor. React Native's types lack both. */
const HANDLE_WEB = { userSelect: "none", cursor: "col-resize" } as unknown as ViewStyle;

/**
 * The line between the main area and a pane on its right. Dragging it left makes the pane wider.
 * Screen readers and keyboards change the width in steps. `onWidth` follows the drag; `onEnd` comes
 * once the user lets go, or after each step.
 */
export function Splitter({
  theme,
  width,
  onWidth,
  onEnd,
}: {
  theme: Theme;
  width: number;
  onWidth: (width: number) => void;
  onEnd?: () => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [hovered, setHovered] = useState(false);
  const latest = useRef({ width, onWidth, onEnd });
  latest.current = { width, onWidth, onEnd };
  const start = useRef(width);
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          start.current = latest.current.width;
          setDragging(true);
        },
        onPanResponderMove: (_, gesture) => latest.current.onWidth(start.current - gesture.dx),
        onPanResponderRelease: () => {
          setDragging(false);
          latest.current.onEnd?.();
        },
        onPanResponderTerminate: () => {
          setDragging(false);
          latest.current.onEnd?.();
        },
      }),
    [],
  );
  const pointer = pointerUi ? { onPointerEnter: () => setHovered(true), onPointerLeave: () => setHovered(false) } : {};
  return (
    <View
      {...responder.panHandlers}
      {...pointer}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="事前レビューの欄の幅"
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => {
        onWidth(width + (event.nativeEvent.actionName === "increment" ? 40 : -40));
        onEnd?.();
      }}
      style={[HANDLE_WEB, { width: 9, marginHorizontal: -4, zIndex: 1, alignItems: "center" }]}
    >
      <View style={{ width: dragging || hovered ? 3 : 1, flex: 1, backgroundColor: dragging || hovered ? focusRingColor(theme.colors) : theme.colors.border }} />
    </View>
  );
}
