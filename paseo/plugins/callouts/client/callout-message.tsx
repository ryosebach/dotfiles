import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { memo, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import { coloredTone, neutralTone, VARIANT_STYLES, type ColoredVariant, type Tone } from "./palette";
import { splitCallouts, type Segment } from "./parse";

export const CALLOUT_MESSAGE_KIND = "callout-message";

export const calloutMessageSchema = z.object({ text: z.string() });

type Props = PluginTimelineItemProps<z.output<typeof calloutMessageSchema>>;
type Theme = Props["theme"];
type CalloutSegment = Extract<Segment, { kind: "callout" }>;

/** Draws one assistant reply: plain parts with Paseo's own Markdown, callouts as cards. */
export function CalloutMessage({ item, theme, layout }: Props) {
  const segments = useMemo(() => splitCallouts(item.data.text), [item.data.text]);
  return (
    <View style={{ gap: layout.compact ? 10 : 12 }}>
      {segments.map((segment, index) =>
        segment.kind === "markdown" ? (
          <MarkdownPart key={index} text={segment.text} />
        ) : segment.variant === "details" ? (
          <DetailsCard key={index} segment={segment} theme={theme} />
        ) : (
          <CalloutCard key={index} segment={segment} variant={segment.variant} theme={theme} />
        ),
      )}
    </View>
  );
}

const MarkdownPart = memo(function MarkdownPart({ text }: { text: string }) {
  return <Markdown>{text}</Markdown>;
});

function cardStyle(tone: Tone) {
  return {
    backgroundColor: tone.background,
    borderWidth: 1,
    borderColor: tone.border,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    gap: 6,
  };
}

function titleStyle(theme: Theme) {
  return {
    color: theme.colors.foreground,
    fontWeight: "600" as const,
    fontSize: theme.fontSize?.base ?? 14,
    flexShrink: 1,
  };
}

const HEADER = { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 };

const CalloutCard = memo(function CalloutCard({
  segment,
  variant,
  theme,
}: {
  segment: CalloutSegment;
  variant: ColoredVariant;
  theme: Theme;
}) {
  const { label, icon } = VARIANT_STYLES[variant];
  const styles = useMemo(() => {
    const tone = coloredTone(variant, theme.colors);
    return {
      labelColor: tone.label,
      card: cardStyle(tone),
      label: { color: tone.label, fontWeight: "700" as const, fontSize: theme.fontSize?.sm ?? 13 },
      title: titleStyle(theme),
    };
  }, [variant, theme]);
  return (
    <View style={styles.card}>
      <View style={HEADER}>
        <Icon name={icon} size={16} color={styles.labelColor} />
        <Text style={styles.label}>{label}</Text>
        {segment.title !== "" ? <Text style={styles.title}>{segment.title}</Text> : null}
      </View>
      {segment.body !== "" ? <Markdown>{segment.body}</Markdown> : null}
    </View>
  );
});

const DetailsCard = memo(function DetailsCard({ segment, theme }: { segment: CalloutSegment; theme: Theme }) {
  const [open, setOpen] = useState(false);
  const styles = useMemo(
    () => ({ card: { ...cardStyle(neutralTone(theme.colors)), paddingVertical: 8 }, title: titleStyle(theme) }),
    [theme],
  );
  const title = segment.title !== "" ? segment.title : "詳細";
  return (
    <View style={styles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={title}
        onPress={() => setOpen((value) => !value)}
        style={HEADER}
      >
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={16} color={theme.colors.foregroundMuted} />
        <Text style={styles.title}>{title}</Text>
      </Pressable>
      {open && segment.body !== "" ? <Markdown>{segment.body}</Markdown> : null}
    </View>
  );
});
