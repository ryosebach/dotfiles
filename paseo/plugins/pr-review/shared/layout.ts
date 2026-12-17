import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Where the user left the layout, kept on this device: whether the pre-review pane is open and how
 * wide it is. Device settings outlive app restarts and plugin reloads, and are not synced to other
 * devices, whose screens differ. Nothing shows them as a setting; they follow the user's last drag.
 */
export const layoutSettings = defineSettings({
  id: "layout",
  scope: "device",
  version: 1,
  schema: z.object({
    prereviewPaneOpen: z.boolean().default(true),
    prereviewPaneWidth: z.number().default(400),
  }),
});

export type PaneLayout = { open: boolean; width: number };
