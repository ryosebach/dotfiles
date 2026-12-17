import { useSettings } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { layoutSettings, type PaneLayout } from "../shared/layout";

const DEFAULT_PANE: PaneLayout = { open: true, width: 400 };

/**
 * The pane layout as last set, while the app runs. Screens open with it at once; the device's
 * settings fill it once per run of the plugin, as they are read only after a screen mounts.
 */
let current: PaneLayout | null = null;

/**
 * The pre-review pane's layout, kept on this device across app restarts and plugin reloads.
 *
 * `pane` is null until the first read finishes, so a screen does not draw the pane at a size the
 * user did not leave it at. `change` shows a new layout at once; `save` stores what is shown and
 * belongs at the end of a user action (a drag that ends, a toggle), never in an effect on a width
 * the window clamps, so a narrow window does not overwrite the user's choice.
 */
export function usePaneLayout(): { pane: PaneLayout | null; change: (next: PaneLayout) => void; save: () => void } {
  const settings = useSettings(layoutSettings);
  const toast = useToast();
  const [pane, setPane] = useState<PaneLayout | null>(current);

  // The first read fills the layout, unless the user changed it while the read was on its way.
  const ready = settings.status === "ready" ? settings.values : null;
  useEffect(() => {
    if (!ready || current) return;
    current = { open: ready.prereviewPaneOpen, width: ready.prereviewPaneWidth };
    setPane(current);
  }, [ready]);

  // A document that cannot be read leaves the defaults on screen. An invalid one holds nothing
  // worth keeping, only a layout, so it goes back to the defaults.
  const handledFailure = useRef(false);
  const failed = settings.status === "error" || settings.status === "invalid";
  useEffect(() => {
    if (!failed || handledFailure.current) return;
    handledFailure.current = true;
    if (!current) {
      current = DEFAULT_PANE;
      setPane(current);
    }
    if (settings.status === "invalid") void settings.reset();
    toast.error(`事前レビューの欄の幅を読み込めませんでした。${settings.status === "error" ? settings.error : ""}`);
  }, [failed, settings, toast]);

  // One save at a time, each against the revision of the latest read, so saves do not conflict
  // with each other. A save that does conflict reads again and tries once more.
  const pending = useRef<PaneLayout | null>(null);
  const saving = useRef(false);
  const failures = useRef(0);
  const [kick, flush] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (saving.current || !pending.current || settings.status !== "ready") return;
    const next = pending.current;
    pending.current = null;
    saving.current = true;
    void settings
      .save({ ...settings.values, prereviewPaneOpen: next.open, prereviewPaneWidth: next.width }, settings.revision)
      .then(async (saved) => {
        if (saved) {
          failures.current = 0;
        } else if (failures.current === 0) {
          failures.current = 1;
          pending.current ??= next;
          await settings.reload();
        } else {
          failures.current = 0;
          toast.error("事前レビューの欄の幅を保存できませんでした。");
        }
      })
      .finally(() => {
        saving.current = false;
        flush();
      });
  }, [settings, kick, toast]);

  const change = useCallback((next: PaneLayout) => {
    current = next;
    setPane(next);
  }, []);
  const save = useCallback(() => {
    if (!current) return;
    pending.current = current;
    flush();
  }, []);
  return { pane, change, save };
}
