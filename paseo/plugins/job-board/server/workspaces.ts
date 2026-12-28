import type { PluginHandlerContext } from "@getpaseo/plugin/server";

type Paseo = PluginHandlerContext["paseo"];
type Workspace = Awaited<ReturnType<Paseo["workspaces"]["list"]>>["entries"][number];

/** Workspaces asked for at a time, the most the daemon hands out. */
const PAGE = 200;

/**
 * Every workspace whose jobs the user sees: not a helper's, and not being archived, as on the pages
 * of the app. The daemon does not list archived ones.
 */
export async function openWorkspaces(paseo: Paseo): Promise<Workspace[]> {
  const workspaces: Workspace[] = [];
  let cursor: string | null = null;
  do {
    const page: { limit: number; cursor?: string } = { limit: PAGE, ...(cursor ? { cursor } : {}) };
    const { entries, pageInfo } = await paseo.workspaces.list({ page });
    workspaces.push(...entries.filter((workspace) => !workspace.background && !workspace.archivingAt));
    cursor = pageInfo.hasMore ? pageInfo.nextCursor : null;
  } while (cursor);
  return workspaces;
}
