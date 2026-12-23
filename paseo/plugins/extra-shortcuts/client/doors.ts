import type { ScreenPlace } from "./places";

/**
 * Opens another plugin's screen, and returns false when that plugin offers no way to.
 *
 * Paseo lets a plugin open only its own screens. But the client code of every plugin runs in one
 * realm, so the plugins of this setup that have screens put a door on
 * `globalThis.__paseoPluginDoors["<plugin id>"]`, whose `openScreen({ screenId, params })` opens them.
 */
export function openThroughDoor({ pluginId, screenId, params }: ScreenPlace): boolean {
  const doors = (globalThis as { __paseoPluginDoors?: Record<string, unknown> }).__paseoPluginDoors;
  const door = doors?.[pluginId] as { openScreen?: unknown } | null | undefined;
  if (typeof door?.openScreen !== "function") return false;
  try {
    door.openScreen({ screenId, params });
    return true;
  } catch {
    // The door refuses a screen that its plugin no longer has.
    return false;
  }
}
