import { useActionHandler, useActionScope, useRpc } from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Image, Modal as WindowModal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { imageBytesRpc } from "../shared/contracts";
import { imageKeyOf, imageTypeOf, type ImageSources } from "../shared/images";
import { ACTIONS, SCOPES } from "./actions";
import { cleanMarkdown, imageLabel, loadsOnOpen, markdownBlocks, type ImageRef, type MarkdownBlock } from "./markdown";
import { MONOSPACE, diffColors } from "./palette";
import { changeLinesOf } from "./suggestion";
import { Button, openOnGitHub, type Theme } from "./parts";
import { objectUrlOf, revokeObjectUrl } from "./web";

/** How many image previews are open, and who wants to know when that changes. */
let openPreviews = 0;
const previewListeners = new Set<() => void>();

const listenToPreviews = (onChange: () => void) => {
  previewListeners.add(onChange);
  return () => {
    previewListeners.delete(onChange);
  };
};

/**
 * Whether an image is open over the whole window. The screen's keys stop meanwhile: the preview is
 * no Paseo dialog, so the screen's key scope would stay active under it.
 */
export function usePreviewOpen(): boolean {
  return useSyncExternalStore(
    listenToPreviews,
    () => openPreviews > 0,
    () => false,
  );
}

/** Counts an open preview while the calling component is mounted. */
function useCountedPreview(): void {
  useEffect(() => {
    openPreviews += 1;
    for (const listener of previewListeners) listener();
    return () => {
      openPreviews -= 1;
      for (const listener of previewListeners) listener();
    };
  }, []);
}

/**
 * The repository a `#123` in a text refers to, by its name (`repoName` in shared/hosts.ts), which
 * makes it a link to that issue or pull request: on a pull request's screen, the pull request's own.
 * Elsewhere `#123` stays text.
 */
export const ReferenceRepo = createContext<string | null>(null);

/** The blocks of a GitHub text, made once per text. */
export const useMarkdownBlocks = (text: string) => {
  const repo = useContext(ReferenceRepo);
  return useMemo(() => markdownBlocks(text, repo), [text, repo]);
};

/**
 * An agent's text, such as a pre-review's summary, with every image left a link: an image's address
 * would be a way out for an agent with no network. A `#123` in it links as in GitHub's texts.
 */
export function AgentMarkdown({ text }: { text: string }) {
  const repo = useContext(ReferenceRepo);
  const markdown = useMemo(() => cleanMarkdown(text, repo), [text, repo]);
  return <Markdown>{markdown}</Markdown>;
}

/**
 * A GitHub text, such as a description or a comment. Lines of nothing but images are drawn at the
 * images' own size, which Paseo's Markdown view stretches to its width; the rest as Markdown.
 * `images` are GitHub's addresses of the text's images, which the screen loads them from. `empty`
 * shows for a text with nothing to draw.
 */
export function MarkdownBody({
  theme,
  text,
  images,
  suggestionBase,
  empty = null,
}: {
  theme: Theme;
  text: string;
  images?: ImageSources;
  suggestionBase?: readonly string[] | null;
  empty?: ReactNode;
}) {
  return <MarkdownBlocks theme={theme} blocks={useMarkdownBlocks(text)} images={images} suggestionBase={suggestionBase} empty={empty} />;
}

/**
 * `suggestionBase` is what a suggested change in the text would replace: the new file's lines the
 * comment is on, as they read now. Without it, a suggestion shows the lines it puts in only.
 */
export function MarkdownBlocks({
  theme,
  blocks,
  images,
  suggestionBase = null,
  empty = null,
}: {
  theme: Theme;
  blocks: readonly MarkdownBlock[];
  images?: ImageSources;
  suggestionBase?: readonly string[] | null;
  empty?: ReactNode;
}) {
  if (blocks.length === 0) return <>{empty}</>;
  if (blocks.length === 1 && blocks[0].kind === "markdown") return <Markdown>{blocks[0].text}</Markdown>;
  return (
    <View style={{ gap: 10 }}>
      {blocks.map((block, index) =>
        block.kind === "markdown" ? (
          <Markdown key={index}>{block.text}</Markdown>
        ) : block.kind === "suggestion" ? (
          <SuggestedChange key={index} theme={theme} base={suggestionBase} lines={block.lines} />
        ) : block.kind === "table" ? (
          <ImageTable key={index} theme={theme} table={block} images={images} />
        ) : (
          <View key={index} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            {block.images.map((image, at) => (
              <LineImage key={at} theme={theme} image={image} source={sourceOf(image.src, images)} />
            ))}
          </View>
        ),
      )}
    </View>
  );
}

const FLEX_ALIGN = { left: "flex-start", center: "center", right: "flex-end" } as const;

/** A heading with no Markdown in it, drawn bold as GitHub draws a table's headings. */
const PLAIN_HEADING = /^[^*_`~[\]<>!|\\&#]*$/;

/**
 * A table with images in it, drawn cell by cell, as Paseo's Markdown view would draw the images as
 * links. The columns share the width, and an image is as wide as it is or as its column, whichever
 * is less, like a comparison of screenshots side by side on GitHub. A plain heading is bold; any
 * other text is Markdown.
 */
function ImageTable({ theme, table, images }: { theme: Theme; table: Extract<MarkdownBlock, { kind: "table" }>; images?: ImageSources }) {
  const border = theme.colors.border;
  return (
    <View style={{ borderWidth: 1, borderColor: border, borderRadius: 6, overflow: "hidden" }}>
      {[table.header, ...table.rows].map((cells, row) => (
        <View
          key={row}
          style={{ flexDirection: "row", borderTopWidth: row === 0 ? 0 : 1, borderColor: border, backgroundColor: row === 0 ? theme.colors.surface2 : undefined }}
        >
          {cells.map((parts, column) => {
            const align = table.align[column];
            return (
              <View
                key={column}
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: 8,
                  gap: 6,
                  borderLeftWidth: column === 0 ? 0 : 1,
                  borderColor: border,
                  alignItems: align ? FLEX_ALIGN[align] : "stretch",
                }}
              >
                {parts.map((part, at) =>
                  part.kind === "images" ? (
                    <View
                      key={at}
                      style={{ alignSelf: "stretch", flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, justifyContent: align ? FLEX_ALIGN[align] : "flex-start" }}
                    >
                      {part.images.map((image, place) => (
                        <LineImage key={place} theme={theme} image={image} source={sourceOf(image.src, images)} />
                      ))}
                    </View>
                  ) : row === 0 && PLAIN_HEADING.test(part.text) ? (
                    <Text key={at} style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14, fontWeight: "600", textAlign: align ?? "left" }}>
                      {part.text}
                    </Text>
                  ) : (
                    <Markdown key={at}>{part.text}</Markdown>
                  ),
                )}
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

/**
 * A suggested change as GitHub shows it: the lines it takes out in red and the lines it puts in in
 * green, with the lines both keep between them. Without `base` it shows the lines it puts in.
 */
function SuggestedChange({ theme, base, lines }: { theme: Theme; base: readonly string[] | null; lines: readonly string[] }) {
  const small = theme.fontSize?.sm ?? 12;
  const code = theme.fontSize?.code ?? 13;
  const colors = diffColors(theme.colors);
  const shown = base ? changeLinesOf(base, lines) : lines.map((text) => ({ kind: "add" as const, text }));
  const unchanged = base !== null && shown.every((line) => line.kind === "same");
  return (
    <View style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: 6, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingVertical: 5, backgroundColor: theme.colors.surface2 }}>
        <Icon name="FileDiff" size={small} color={theme.colors.foregroundMuted} />
        <Text style={{ flexShrink: 1, color: theme.colors.foregroundMuted, fontSize: small }}>
          {base ? (unchanged ? "変更の提案（今の行と同じ）" : "変更の提案") : "変更の提案（元の行は差分の中で見られます）"}
        </Text>
      </View>
      {shown.length === 0 ? (
        <Text style={{ paddingHorizontal: 8, paddingVertical: 4, color: theme.colors.foregroundMuted, fontSize: small }}>（行を消す提案）</Text>
      ) : (
        shown.map((line, index) => (
          <View
            key={index}
            style={{
              flexDirection: "row",
              backgroundColor: line.kind === "add" ? colors.addBackground : line.kind === "del" ? colors.deleteBackground : undefined,
            }}
          >
            <Text
              style={{
                width: 20,
                textAlign: "center",
                fontFamily: MONOSPACE,
                fontSize: code,
                color: line.kind === "add" ? colors.addMarker : line.kind === "del" ? colors.deleteMarker : theme.colors.foregroundMuted,
              }}
            >
              {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
            </Text>
            <Text style={{ flex: 1, paddingRight: 8, fontFamily: MONOSPACE, fontSize: code, color: theme.colors.foreground }}>{line.text || " "}</Text>
          </View>
        ))
      )}
    </View>
  );
}

type Size = { width: number; height: number };

const web = Platform.OS === "web";

/**
 * Where an image is loaded from, if anywhere: GitHub's address of it, which tells no other site the
 * pull request was opened and holds an upload's signature, else a badge's own address. Null leaves
 * the image a link.
 */
function sourceOf(src: string, images: ImageSources | undefined): string | null {
  return images?.[src] ?? (loadsOnOpen(src) ? src : null);
}

/**
 * The address an image is drawn from. One of GitHub's is read by the daemon, which keeps it, and
 * drawn from the bytes it hands back: an upload's signature runs out five minutes after the screen
 * got it, a kept image does not. A badge's own address is loaded as it is. Null while there is
 * nothing to draw yet, or nothing will be.
 */
function useImageUrl(image: ImageRef, source: string | null): { url: string | null; failed: boolean } {
  const viaDaemon = web && source !== null && imageKeyOf(source) !== null;
  const readImage = useRpc(imageBytesRpc);
  const latest = useRef(source);
  latest.current = source;
  const query = useQuery({
    queryKey: ["pr-image", image.src],
    queryFn: () => readImage({ url: latest.current ?? "" }),
    enabled: viaDaemon,
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: false,
  });
  // A read that failed, say on a signature that had run out, is tried again with the next address.
  const { isError, refetch } = query;
  useEffect(() => {
    if (viaDaemon && isError) void refetch();
  }, [source]);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  useEffect(() => {
    const type = query.data ? imageTypeOf(query.data) : null;
    const url = query.data && type ? objectUrlOf(query.data, type) : null;
    setObjectUrl(url);
    return () => {
      if (url) revokeObjectUrl(url);
    };
  }, [query.data]);
  if (!web || source === null) return { url: null, failed: false };
  if (!viaDaemon) return { url: source, failed: false };
  return { url: objectUrl, failed: query.isError };
}

/**
 * One image of a line, at its own size and never wider than the line, on the web, where badges
 * (SVG) draw. An image with nothing to draw from, or one that is loading or will not load, shows
 * as the link it was. Pressed, an image that is a link opens where it leads; any other opens large
 * in the app.
 */
function LineImage({ theme, image, source }: { theme: Theme; image: ImageRef; source: string | null }) {
  const { url, failed: readFailed } = useImageUrl(image, source);
  const [size, setSize] = useState<Size | null>(null);
  const [failed, setFailed] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  useEffect(() => {
    if (!url) return undefined;
    let live = true;
    setSize(null);
    setFailed(false);
    Image.getSize(
      url,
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
  }, [url]);

  if (!url || readFailed || failed || !size) {
    return (
      <Pressable accessibilityRole="link" accessibilityLabel={imageLabel(image.alt)} onPress={() => openOnGitHub(image.href ?? image.src)} hitSlop={4}>
        <Text style={{ color: theme.colors.accent, fontSize: theme.fontSize?.base ?? 14, textDecorationLine: "underline" }}>{imageLabel(image.alt)}</Text>
      </Pressable>
    );
  }
  // The size the tag asks for, else the image's own; a height alone keeps the image's proportions.
  const width = image.width ?? (image.height ? Math.round((size.width * image.height) / size.height) : size.width);
  const { href } = image;
  return (
    <>
      <Pressable
        accessibilityRole={href ? "link" : "button"}
        accessibilityLabel={href ? imageLabel(image.alt) : `${imageLabel(image.alt)}を大きく見る`}
        onPress={() => (href ? openOnGitHub(href) : setPreviewing(true))}
        style={{ width, maxWidth: "100%" }}
      >
        <Image source={{ uri: url }} accessibilityLabel={image.alt} resizeMode="contain" style={{ width: "100%", aspectRatio: size.width / size.height }} onError={() => setFailed(true)} />
      </Pressable>
      {previewing ? <ImagePreview theme={theme} image={image} url={url} size={size} onClose={() => setPreviewing(false)} /> : null}
    </>
  );
}

/**
 * An image over the whole window, darkened around it: as large as the window allows, and no larger
 * than the image itself. Esc, X, the close button or a press on the dark around the image closes it.
 * Paseo's own dialogs are as narrow as a form, too narrow for a screenshot.
 */
function ImagePreview({ theme, image, url, size, onClose }: { theme: Theme; image: ImageRef; url: string; size: Size; onClose: () => void }) {
  useCountedPreview();
  const scope = useActionScope(SCOPES.preview);
  useActionHandler(ACTIONS.previewClose.id, onClose, { scope });
  const small = theme.fontSize?.sm ?? 12;
  return (
    <WindowModal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: "rgba(0, 0, 0, 0.88)" }}>
        <Pressable accessibilityRole="button" accessibilityLabel="閉じる" onPress={onClose} style={StyleSheet.absoluteFill} />
        <View pointerEvents="box-none" style={{ flex: 1, padding: 20, gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ flex: 1, color: "#ffffff", fontSize: small }} numberOfLines={1}>
              {`${image.alt.trim() || "画像"}  ·  ${size.width} × ${size.height}`}
            </Text>
            <Button theme={theme} icon="ExternalLink" label="ブラウザで開く" onPress={() => openOnGitHub(image.src)} />
            <Button theme={theme} icon="X" label="閉じる" onPress={onClose} shortcut={ACTIONS.previewClose.id} />
          </View>
          <View pointerEvents="box-none" style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
            <Image
              source={{ uri: url }}
              accessibilityLabel={image.alt}
              resizeMode="contain"
              style={{ width: "100%", height: "100%", maxWidth: size.width, maxHeight: size.height }}
            />
          </View>
        </View>
      </View>
    </WindowModal>
  );
}
