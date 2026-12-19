import { Markdown } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Image, Platform, Pressable, Text, View } from "react-native";
import { imageLabel, loadsOnOpen, markdownBlocks, type ImageRef, type MarkdownBlock } from "./markdown";
import { openOnGitHub, type Theme } from "./parts";

/** The blocks of a GitHub text, made once per text. */
export const useMarkdownBlocks = (text: string) => useMemo(() => markdownBlocks(text), [text]);

/**
 * A GitHub text, such as a description or a comment. Lines of nothing but images are drawn at the
 * images' own size, which Paseo's Markdown view stretches to its width; the rest as Markdown.
 * `empty` shows for a text with nothing to draw.
 */
export function MarkdownBody({ theme, text, empty = null }: { theme: Theme; text: string; empty?: ReactNode }) {
  return <MarkdownBlocks theme={theme} blocks={useMarkdownBlocks(text)} empty={empty} />;
}

export function MarkdownBlocks({ theme, blocks, empty = null }: { theme: Theme; blocks: readonly MarkdownBlock[]; empty?: ReactNode }) {
  if (blocks.length === 0) return <>{empty}</>;
  if (blocks.length === 1 && blocks[0].kind === "markdown") return <Markdown>{blocks[0].text}</Markdown>;
  return (
    <View style={{ gap: 10 }}>
      {blocks.map((block, index) =>
        block.kind === "markdown" ? (
          <Markdown key={index}>{block.text}</Markdown>
        ) : (
          <View key={index} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            {block.images.map((image, at) => (
              <LineImage key={at} theme={theme} image={image} />
            ))}
          </View>
        ),
      )}
    </View>
  );
}

type Size = { width: number; height: number };

/**
 * One image of a line, at its own size and never wider than the line. Only images `loadsOnOpen`
 * takes are loaded, and only on the web, where badges (SVG) draw; the rest, and an image that is
 * loading or will not load, show as the link they were. Pressed, it opens where its link leads, or
 * the image itself.
 */
function LineImage({ theme, image }: { theme: Theme; image: ImageRef }) {
  const loads = Platform.OS === "web" && loadsOnOpen(image.src);
  const [size, setSize] = useState<Size | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!loads) return undefined;
    let live = true;
    setSize(null);
    setFailed(false);
    Image.getSize(
      image.src,
      (width, height) => {
        if (!live) return;
        if (width > 0 && height > 0) setSize({ width, height });
        else setFailed(true);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [loads, image.src]);
  const target = image.href ?? image.src;

  if (!loads || failed || !size) {
    return (
      <Pressable accessibilityRole="link" accessibilityLabel={imageLabel(image.alt)} onPress={() => openOnGitHub(target)} hitSlop={4}>
        <Text style={{ color: theme.colors.accent, fontSize: theme.fontSize?.base ?? 14, textDecorationLine: "underline" }}>{imageLabel(image.alt)}</Text>
      </Pressable>
    );
  }
  // The size the tag asks for, else the image's own; a height alone keeps the image's proportions.
  const width = image.width ?? (image.height ? Math.round((size.width * image.height) / size.height) : size.width);
  return (
    <Pressable accessibilityRole="link" accessibilityLabel={imageLabel(image.alt)} onPress={() => openOnGitHub(target)} style={{ width, maxWidth: "100%" }}>
      <Image source={{ uri: image.src }} accessibilityLabel={image.alt} resizeMode="contain" style={{ width: "100%", aspectRatio: size.width / size.height }} onError={() => setFailed(true)} />
    </Pressable>
  );
}
