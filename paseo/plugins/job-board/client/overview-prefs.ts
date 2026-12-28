import { defineSettings } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

/**
 * How the user last left the overview, kept on this device: the day's list, the list or the board,
 * how the board groups its jobs, and whether it shows done jobs. Device settings outlive app
 * restarts and plugin reloads. Nothing shows them as a setting; they follow the user's last choice
 * on the page.
 */
export const overviewSettings = defineSettings({
  id: "overview",
  scope: "device",
  version: 2,
  schema: z.object({
    view: z.enum(["today", "list", "board"]).default("today"),
    grouping: z.enum(["none", "workspace", "project"]).default("workspace"),
    showDone: z.boolean().default(false),
  }),
  // The day's list came with version 2. The page opens with it once, whatever it showed before.
  migrate: (values) => ({ ...(values as object), view: "today" }),
});

export type OverviewPrefs = z.output<(typeof overviewSettings)["schema"]>;

const DEFAULTS: OverviewPrefs = { view: "today", grouping: "workspace", showDone: false };

/**
 * The choices while the app runs. The page opens with them at once; the device's settings fill them
 * once per run of the plugin, as they are read only after the page mounts.
 */
let current: OverviewPrefs | null = null;

/**
 * The overview's choices and a function that changes some of them. A change shows at once, and is
 * saved once the settings are read. A save that conflicts with another window's reads them again,
 * and the next change saves over them. Settings that cannot be read leave the defaults; an invalid
 * document, which holds nothing but these choices, goes back to them.
 */
export function useOverviewPrefs(): [OverviewPrefs, (patch: Partial<OverviewPrefs>) => void] {
  const settings = useSettings(overviewSettings);
  const [prefs, setPrefs] = useState<OverviewPrefs>(current ?? DEFAULTS);
  const unsaved = useRef(false);
  const ready = settings.status === "ready" ? settings : null;
  useEffect(() => {
    if (!ready) return;
    if (!current) {
      current = { ...DEFAULTS, ...ready.values };
      setPrefs(current);
    }
    if (!unsaved.current) return;
    unsaved.current = false;
    void ready.save(current, ready.revision).then((saved) => {
      if (!saved) void ready.reload();
    });
  }, [ready, prefs]);
  const invalid = settings.status === "invalid";
  useEffect(() => {
    if (invalid) void settings.reset();
    // Only the change to invalid matters; `settings` changes on every read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invalid]);
  const change = (patch: Partial<OverviewPrefs>) => {
    current = { ...(current ?? prefs), ...patch };
    unsaved.current = true;
    setPrefs(current);
  };
  return [prefs, change];
}
