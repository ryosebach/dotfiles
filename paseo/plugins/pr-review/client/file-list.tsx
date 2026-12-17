import { FlatList, Icon, Shortcut, TextInput } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useRef, type RefObject } from "react";
import { Pressable, Text, View, type FlatList as NativeFlatList, type TextInput as NativeTextInput } from "react-native";
import { ACTIONS } from "./actions";
import type { PrFile } from "../shared/contracts";
import { viewedCount } from "./filter";
import { fileStatus, splitPath } from "./labels";
import { badgeColors } from "./palette";
import { Badge, Button, FIELD_RESET, Message, isPlainEscape, useFieldFocus, type Theme } from "./parts";

export function FileList({
  theme,
  files,
  visible,
  selected,
  threadCounts,
  onSelect,
  onToggleViewed,
  query,
  onQuery,
  onlyUnviewed,
  onOnlyUnviewed,
  truncated,
  filterRef,
  showKeys,
  followToken,
}: {
  theme: Theme;
  files: PrFile[];
  visible: PrFile[];
  selected: string | null;
  threadCounts: Map<string, number>;
  onSelect: (path: string) => void;
  onToggleViewed: (file: PrFile) => void;
  query: string;
  onQuery: (query: string) => void;
  onlyUnviewed: boolean;
  onOnlyUnviewed: (value: boolean) => void;
  truncated: boolean;
  /** Lets "/" move the cursor into the filter, and Esc out of it. */
  filterRef: RefObject<NativeTextInput | null>;
  /** Draws the keyboard keys under the list, on layouts with room for them. */
  showKeys: boolean;
  /** Changes each time a key moves the selection; a click leaves the list where it is. */
  followToken: number;
}) {
  const small = theme.fontSize?.sm ?? 12;
  const filterFocus = useFieldFocus(theme);
  const listRef = useRef<NativeFlatList<PrFile>>(null);
  // J, K and N move the selection; the list follows it.
  const selectedIndex = selected === null ? -1 : visible.findIndex((file) => file.path === selected);
  const selectedIndexRef = useRef(selectedIndex);
  selectedIndexRef.current = selectedIndex;
  useEffect(() => {
    if (followToken === 0) return;
    const index = selectedIndexRef.current;
    if (index >= 0) listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
  }, [followToken]);
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{ padding: 10, gap: 8, borderBottomWidth: 1, borderColor: theme.colors.border }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 8,
            borderWidth: 1,
            borderColor: filterFocus.borderColor,
            borderRadius: 8,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Icon name="Search" size={14} color={theme.colors.foregroundMuted} />
          <TextInput
            ref={filterRef}
            {...filterFocus.focusProps}
            // Esc leaves the filter, so the letter keys of the screen work again.
            onKeyPress={(event) => {
              if (isPlainEscape(event)) filterRef.current?.blur();
            }}
            value={query}
            onChangeText={onQuery}
            placeholder="パスで絞り込む（-test で除外）"
            placeholderTextColor={theme.colors.foregroundMuted}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="ファイルをパスで絞り込む"
            style={{ ...FIELD_RESET, flex: 1, minWidth: 0, paddingVertical: 6, color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14 }}
          />
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: small }}>
            {`Viewed ${viewedCount(files)} / ${files.length}`}
            {visible.length !== files.length ? `（${visible.length} 件を表示）` : ""}
          </Text>
          <Button
            theme={theme}
            icon={onlyUnviewed ? "EyeOff" : "Eye"}
            label="未チェックだけ"
            active={onlyUnviewed}
            shortcut={ACTIONS.fileOnlyUnviewed.id}
            onPress={() => onOnlyUnviewed(!onlyUnviewed)}
          />
        </View>
        {truncated ? (
          <Text style={{ color: theme.colors.statusWarning, fontSize: small }}>GitHub が返すのは最初の 3000 ファイルまでです。</Text>
        ) : null}
      </View>
      <FlatList
        ref={listRef}
        data={visible}
        extraData={{ selected, threadCounts }}
        keyExtractor={(file) => file.path}
        onScrollToIndexFailed={({ index, averageItemLength }) =>
          listRef.current?.scrollToOffset({ offset: Math.max(0, averageItemLength * index - 120), animated: true })
        }
        renderItem={({ item }) => (
          <FileRow
            theme={theme}
            file={item}
            selected={item.path === selected}
            threads={threadCounts.get(item.path) ?? 0}
            onSelect={onSelect}
            onToggleViewed={onToggleViewed}
          />
        )}
        ListEmptyComponent={<Message theme={theme} icon="Search" text="一致するファイルはありません。" />}
      />
      {showKeys ? <KeyHelp theme={theme} /> : null}
    </View>
  );
}

/** The keys of the review screen. Each badge follows the user's own keys from Settings. */
function KeyHelp({ theme }: { theme: Theme }) {
  const style = { color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 };
  const entry = (action: string, label: string) => (
    <View key={action} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Shortcut action={action} />
      <Text style={style}>{label}</Text>
    </View>
  );
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, padding: 10, borderTopWidth: 1, borderColor: theme.colors.border }}>
      {entry(ACTIONS.fileNext.id, "次")}
      {entry(ACTIONS.filePrevious.id, "前")}
      {entry(ACTIONS.fileUnviewed.id, "次の未チェック")}
      {entry(ACTIONS.fileViewed.id, "Viewed")}
      {entry(ACTIONS.fileFilter.id, "絞り込み")}
      {entry(ACTIONS.reviewSubmit.id, "送信")}
      {entry(ACTIONS.reviewSubmitApprove.id, "承認で送信")}
      {entry(ACTIONS.viewOverview.id, "概要")}
    </View>
  );
}

const FileRow = memo(function FileRow({
  theme,
  file,
  selected,
  threads,
  onSelect,
  onToggleViewed,
}: {
  theme: Theme;
  file: PrFile;
  selected: boolean;
  threads: number;
  onSelect: (path: string) => void;
  onToggleViewed: (file: PrFile) => void;
}) {
  const small = theme.fontSize?.sm ?? 12;
  const status = fileStatus(file.status);
  const { directory, name } = splitPath(file.path);
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", backgroundColor: selected ? theme.colors.surface2 : "transparent" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={file.path}
        accessibilityState={{ selected }}
        onPress={() => onSelect(file.path)}
        style={({ pressed }) => ({
          flex: 1,
          minWidth: 0,
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 8,
          paddingVertical: 7,
          paddingLeft: 10,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <View style={{ paddingTop: 2 }}>
          <Icon name={status.icon} size={14} color={badgeColors(theme.colors, status.tone).text} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: small + 1, fontWeight: "600" }}>{name}</Text>
          {directory !== "" ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>{directory}</Text> : null}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 2 }}>
            <Text style={{ fontSize: small }}>
              <Text style={{ color: theme.colors.statusSuccess }}>{`+${file.additions}`}</Text>
              {" "}
              <Text style={{ color: theme.colors.statusDanger }}>{`−${file.deletions}`}</Text>
            </Text>
            {threads > 0 ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                <Icon name="MessageSquare" size={small} color={theme.colors.foregroundMuted} />
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: small }}>{String(threads)}</Text>
              </View>
            ) : null}
          </View>
        </View>
      </Pressable>
      <ViewedToggle theme={theme} file={file} onToggle={onToggleViewed} />
    </View>
  );
});

/** GitHub's Viewed check of a file. A file that changed after it was viewed reads "変更あり". */
export function ViewedToggle({
  theme,
  file,
  onToggle,
  withLabel = false,
}: {
  theme: Theme;
  file: PrFile;
  onToggle: (file: PrFile) => void;
  withLabel?: boolean;
}) {
  const viewed = file.viewedState === "VIEWED";
  const changed = file.viewedState === "DISMISSED";
  const small = theme.fontSize?.sm ?? 12;
  let mark;
  if (changed) {
    mark = <Badge theme={theme} spec={{ tone: "warning", icon: "History", label: "変更あり" }} />;
  } else {
    mark = (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <Icon name={viewed ? "CircleCheck" : "Circle"} size={16} color={viewed ? theme.colors.statusSuccess : theme.colors.foregroundMuted} />
        {withLabel ? <Text style={{ color: viewed ? theme.colors.statusSuccess : theme.colors.foregroundMuted, fontSize: small }}>Viewed</Text> : null}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: viewed }}
      accessibilityLabel={viewed ? "Viewed を外す" : "Viewed にする"}
      onPress={() => onToggle(file)}
      hitSlop={6}
      style={({ pressed }) => ({ paddingVertical: 8, paddingHorizontal: 10, opacity: pressed ? 0.6 : 1 })}
    >
      {mark}
    </Pressable>
  );
}
