import { useActionScope, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Modal, Shortcut } from "@getpaseo/plugin/client/ui";
import { useCallback, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { ACTIONS, SCOPES, type ActionSpec } from "./actions";
import type { Act, Cursor } from "./cursor";
import { Key, KeyHint, LEAVE } from "./keys";
import type { OverviewPrefs } from "./overview-prefs";
import { editingText, focusOn, leaveText, tabbedTo, widenDialog } from "./web";

type Theme = PluginScreenProps["theme"];
type PageView = OverviewPrefs["view"];

/** What the keys do with the cursor's card; each is the action of the same name. */
const CARD_ACTS = ["answer", "done", "later", "link", "chat", "goal", "quick", "agree", "out", "raise", "lower"] as const satisfies readonly Act[];

/**
 * The keys of the page of every workspace's jobs, while it is in front: they move the cursor, act on
 * its card and change the view. Enter, Escape and the arrows come through while the user types in a
 * field, which keeps them; Enter also goes to a button the user went to with Tab.
 */
export function PageKeys({
  cursor,
  onView,
  onMore,
  onUndo,
  onList,
}: {
  cursor: Cursor;
  onView: (view: PageView) => void;
  /** Shows the jobs the view leaves out, or hides them again; not given where the view answers the key itself. */
  onMore?: () => void;
  /** Takes back the last tick; given while the page offers to. */
  onUndo?: () => void;
  /** Shows the list of keys. */
  onList: () => void;
}) {
  useActionScope(SCOPES.page);
  useActionScope(SCOPES.job);
  /** The focus goes where the cursor is, so that Tab goes on from its card. */
  const follow = () => focusOn(cursor.current?.node());
  const move = (go: () => unknown) => () => {
    if (editingText()) return LEAVE;
    go();
    follow();
  };
  const act = (name: Act) => {
    cursor.run(name);
    follow();
  };
  return (
    <>
      <Key action={ACTIONS.next} holds run={move(() => cursor.move(1))} />
      <Key action={ACTIONS.previous} holds run={move(() => cursor.move(-1))} />
      <Key action={ACTIONS.right} holds run={move(() => cursor.side(1))} />
      <Key action={ACTIONS.left} holds run={move(() => cursor.side(-1))} />
      <Key
        action={ACTIONS.open}
        run={() => {
          const control = tabbedTo();
          if (editingText() || (control !== null && !cursor.isCard(control))) return LEAVE;
          act("open");
        }}
      />
      {CARD_ACTS.map((name) => (
        <Key key={name} action={ACTIONS[name]} run={() => act(name)} />
      ))}
      <Key action={ACTIONS.undo} run={() => (onUndo ? onUndo() : act("undo"))} />
      <Key action={ACTIONS.viewToday} run={() => onView("today")} />
      <Key action={ACTIONS.viewList} run={() => onView("list")} />
      <Key action={ACTIONS.viewBoard} run={() => onView("board")} />
      {onMore ? <Key action={ACTIONS.more} run={onMore} /> : null}
      <Key action={ACTIONS.help} run={onList} />
      <Key
        action={ACTIONS.leave}
        run={() => {
          if (!leaveText() && !cursor.run("close")) return LEAVE;
          follow();
        }}
      />
    </>
  );
}

/**
 * The keys that serve now, in a line under the page. Those the cursor's card does not take are
 * dimmed, so that the others stay where they are as the cursor moves.
 */
export function KeyBar({
  cursor,
  theme,
  padding,
  view,
  undoable,
  onList,
}: {
  cursor: Cursor;
  theme: Theme;
  /** The page's padding, which the line keeps at its sides. */
  padding: number;
  view: PageView;
  /** Whether the page offers to take back a tick, whatever the cursor's card offers. */
  undoable: boolean;
  onList: () => void;
}) {
  const can = useSyncExternalStore(cursor.subscribe, cursor.can).split(" ");
  const small = theme.fontSize?.sm ?? 12;
  const hint = (name: Exclude<Act, "close">, label: string, offered = can.includes(name)) => (
    <KeyHint key={name} theme={theme} actions={[ACTIONS[name]]} dimmed={!offered}>
      {label}
    </KeyHint>
  );
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        paddingHorizontal: padding,
        paddingVertical: 8,
        borderTopWidth: 1,
        borderColor: theme.colors.border,
      }}
    >
      {/* What does not fit in one line is left out. The list of keys has it. */}
      <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 14, height: small + 10, overflow: "hidden" }}>
        <KeyHint theme={theme} actions={view === "board" ? [ACTIONS.left, ACTIONS.next, ACTIONS.previous, ACTIONS.right] : [ACTIONS.next, ACTIONS.previous]}>
          動かす
        </KeyHint>
        {hint("open", "開く")}
        {hint("done", "完了")}
        {hint("later", "あとで")}
        {hint("answer", "返事")}
        {view === "today" ? [hint("goal", "ゴールへ"), hint("quick", "サクッとへ"), hint("agree", "案のとおり")] : null}
        {hint("undo", "元に戻す", undoable || can.includes("undo"))}
      </View>
      <Pressable accessibilityRole="button" onPress={onList} hitSlop={6}>
        <KeyHint theme={theme} actions={[ACTIONS.help]}>
          キーの一覧
        </KeyHint>
      </Pressable>
    </View>
  );
}

/** The list of keys, by where they serve. The names are those in Settings, without the place before them. */
const LISTED: readonly { title: string; hint?: string; actions: readonly ActionSpec[] }[] = [
  {
    title: "カードを選ぶ",
    hint: "矢印キーでも動かせます。",
    actions: [ACTIONS.next, ACTIONS.previous, ACTIONS.right, ACTIONS.left, ACTIONS.open],
  },
  {
    title: "選んだジョブ（詳細の画面でも同じ）",
    actions: [ACTIONS.answer, ACTIONS.done, ACTIONS.undo, ACTIONS.later, ACTIONS.link, ACTIONS.chat],
  },
  {
    title: "今日",
    actions: [ACTIONS.goal, ACTIONS.quick, ACTIONS.agree, ACTIONS.out, ACTIONS.raise, ACTIONS.lower, ACTIONS.flow, ACTIONS.ask],
  },
  {
    title: "ジョブの詳細",
    actions: [ACTIONS.detailNext, ACTIONS.detailPrevious, ACTIONS.check, ACTIONS.send],
  },
  {
    title: "あとでにする日",
    actions: [ACTIONS.dayFirst, ACTIONS.daySecond, ACTIONS.dayThird, ACTIONS.dayWritten],
  },
  {
    title: "画面",
    actions: [ACTIONS.viewToday, ACTIONS.viewList, ACTIONS.viewBoard, ACTIONS.more, ACTIONS.leave, ACTIONS.help],
  },
];

/** The width of the list of keys on a wide window, enough for two columns. */
const LIST_WIDTH = 720;

/** Every key of the page and of the detail view, in a dialog. */
export function KeyList({ theme, compact, onClose }: { theme: Theme; compact: boolean; onClose: () => void }) {
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  const box = useCallback(
    (node: View | null) => {
      if (!node) return;
      if (!compact) widenDialog(node, LIST_WIDTH);
      // Paseo would put the focus on the button that closes the dialog, and show its name over the list.
      focusOn(node);
    },
    [compact],
  );
  return (
    <Modal title="キーの一覧" open onOpenChange={(next) => (next ? undefined : onClose())}>
      <Modal.Content>
        <View ref={box} tabIndex={-1} style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 32, rowGap: 20, outlineWidth: 0 }}>
          {LISTED.map(({ title, hint, actions }) => (
            <View key={title} style={{ flexGrow: 1, flexBasis: 280, gap: 6 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, fontWeight: "700" }}>{title}</Text>
              {actions.map((action) => (
                <View key={action.id} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <View style={{ minWidth: 56, alignItems: "flex-start" }}>
                    <Shortcut action={action.id} />
                  </View>
                  <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: base }}>{action.title.replace(/^[^：]*：/, "")}</Text>
                </View>
              ))}
              {hint ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>{hint}</Text> : null}
            </View>
          ))}
        </View>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, lineHeight: small + 6 }}>
          文字だけのキーは、入力欄に文字を打っている間は反応しません。どのキーも、設定の「ショートカット」で変えられます。
        </Text>
      </Modal.Content>
    </Modal>
  );
}
