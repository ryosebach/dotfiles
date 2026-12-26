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

/** What a card shows of a page of an enterprise's own GitHub: what GitHub's API says of it. */
export const githubPreviewSchema = z.object({
  kind: z.literal("github"),
  /** What the page is of. */
  page: z.enum(["repo", "commit", "file", "folder", "run", "discussion"]),
  /** The page in the browser: the link as it is. */
  url: z.string(),
  /** Where it is: the repository, unless that is what the page is of, and the host. */
  place: z.string(),
  title: z.string(),
  /** How it stands: the checks of a commit, how a run ended, or whether a question is answered. */
  state: z.object({ tone: z.enum(["good", "bad", "busy", "quiet"]), label: z.string() }).nullable(),
  /** For prose, the heading linked, or the title of the text. */
  section: z.string().nullable(),
  /** `code` spans keep their backticks. */
  description: z.string().nullable(),
  /** For code, the lines linked with a few around them, or the start of the file: see `Code` in github.ts. */
  code: z.object({ first: z.number(), lines: z.array(z.string()), linked: z.tuple([z.number(), z.number()]).nullable(), rest: z.number() }).nullable(),
  /** The author, the size, the time and the like, shown on one line. */
  facts: z.array(z.string()),
});
export type GitHubPreview = z.infer<typeof githubPreviewSchema>;

export const linkPreviewSchema = z.discriminatedUnion("kind", [docsPreviewSchema, pagePreviewSchema, githubPreviewSchema]);
export type LinkPreview = z.infer<typeof linkPreviewSchema>;

export const linkPreviewRpc = defineRpc({
  name: "link.preview",
  input: z.object({ href: z.string().max(2048) }),
  output: linkPreviewSchema,
});
