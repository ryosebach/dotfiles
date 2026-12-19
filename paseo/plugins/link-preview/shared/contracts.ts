import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** What a card shows of a Paseo docs page, or of the section a link points at. */
export const docsPreviewSchema = z.object({
  kind: z.literal("paseo-docs"),
  /** The page in the browser, at the section linked. */
  url: z.string(),
  title: z.string(),
  /** The heading of the section linked; null for the page as a whole, or when no heading has the anchor. */
  section: z.string().nullable(),
  /** The link's anchor when no heading has it: the start of the page is shown instead. */
  missing: z.string().nullable(),
  /** The first paragraph of the section, or of the page. `code` spans keep their backticks. */
  excerpt: z.string(),
});
export type DocsPreview = z.infer<typeof docsPreviewSchema>;

/** What a card shows of any other page: what the page gives for previews of it. */
export const pagePreviewSchema = z.object({
  kind: z.literal("page"),
  /** Where the page was read, after any redirects. */
  url: z.string(),
  /** The host of that address, shown on the card whatever the page calls itself. */
  host: z.string(),
  siteName: z.string().nullable(),
  title: z.string(),
  description: z.string().nullable(),
});
export type PagePreview = z.infer<typeof pagePreviewSchema>;

export const linkPreviewSchema = z.discriminatedUnion("kind", [docsPreviewSchema, pagePreviewSchema]);
export type LinkPreview = z.infer<typeof linkPreviewSchema>;

export const linkPreviewRpc = defineRpc({
  name: "link.preview",
  input: z.object({ href: z.string().max(2048) }),
  output: linkPreviewSchema,
});
