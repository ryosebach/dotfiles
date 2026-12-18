import { useEffect, useRef } from "react";
import type { FlatList as NativeFlatList, LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";

/** How far a key scrolls: a few lines, four tenths of the view (J and K on the overview), or half of it. */
export type ScrollSize = "line" | "part" | "half";

/** What the review screen's keys scroll, in the view on screen. */
export type ScrollControl = { scroll: (direction: 1 | -1, size: ScrollSize) => void };

/** About three lines of a diff. */
const LINE = 60;

/** The offset a step of `size` leads to, within the list. */
export function stepTo(state: { offset: number; height: number; content: number }, direction: 1 | -1, size: ScrollSize): number {
  const step = size === "line" ? LINE : Math.max(80, state.height * (size === "half" ? 0.5 : 0.4));
  const max = Math.max(0, state.content - state.height);
  return Math.min(max, Math.max(0, state.offset + direction * step));
}

/**
 * Follows where a list is scrolled, and hands the screen a control that scrolls it by a step while
 * the list is mounted. Spread `listProps` on the FlatList and give it `listRef`.
 */
export function useKeyScroll<T>(controlRef: { current: ScrollControl | null } | undefined) {
  const listRef = useRef<NativeFlatList<T>>(null);
  const state = useRef({ offset: 0, height: 0, content: 0 });
  useEffect(() => {
    if (!controlRef) return;
    const control: ScrollControl = {
      scroll: (direction, size) => {
        const offset = stepTo(state.current, direction, size);
        state.current.offset = offset;
        // A held arrow key repeats faster than an animation ends, so small steps jump.
        listRef.current?.scrollToOffset({ offset, animated: size !== "line" });
      },
    };
    controlRef.current = control;
    return () => {
      if (controlRef.current === control) controlRef.current = null;
    };
  }, [controlRef]);
  const listProps = {
    scrollEventThrottle: 32,
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      state.current.offset = event.nativeEvent.contentOffset.y;
    },
    onLayout: (event: LayoutChangeEvent) => {
      state.current.height = event.nativeEvent.layout.height;
    },
    onContentSizeChange: (_width: number, height: number) => {
      state.current.content = height;
    },
  };
  return { listRef, listProps };
}
