import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { AutoplayMode } from "../shared/speech";
import { pluginDirectory } from "./voice";

/**
 * What decides whether the Mac running the daemon plays a new row by itself: where its sound goes, whether it is
 * at home, and whether a meeting app has a microphone open. Everything here reads the Mac and changes nothing.
 */

const run = promisify(execFile);

/** A process using a microphone: its bundle ID, and the name of the running app it belongs to. */
export interface MicrophoneApp {
  bundle: string;
  name: string;
}

export interface AudioState {
  /** The default output device, or null when there is none. */
  output: { name: string; transport: string } | null;
  mic: MicrophoneApp[];
}

export type Decision =
  | { play: true; waitForMic: boolean; output: string }
  | { play: false; reason: string };

function matches(bundle: string, app: string): boolean {
  return bundle === app || bundle.startsWith(`${app}.`);
}

let helper: Promise<string> | null = null;

/**
 * The audio-state helper, compiled from server/native/audio-state.swift into bin/ when missing or older than its
 * source. Compiling takes some seconds and needs the Command Line Tools (xcrun swiftc).
 */
function helperPath(): Promise<string> {
  helper ??= (async () => {
    const directory = await pluginDirectory();
    const source = join(directory, "server", "native", "audio-state.swift");
    const binary = join(directory, "bin", "audio-state");
    const [built, written] = await Promise.all([stat(binary).catch(() => null), stat(source)]);
    if (built && built.mtimeMs >= written.mtimeMs) return binary;
    await mkdir(dirname(binary), { recursive: true });
    await run("/usr/bin/xcrun", ["swiftc", "-O", "-o", binary, source], { timeout: 180_000 });
    console.log(`[chibi-voice] compiled ${binary}`);
    return binary;
  })().catch((error: unknown) => {
    helper = null;
    throw error;
  });
  return helper;
}

/** Compiles the helper ahead of the first row, so that the first decision does not wait for it. */
export function prepareConditions(): void {
  helperPath().catch((error: unknown) => {
    console.error(`[chibi-voice] could not compile the audio-state helper: ${error instanceof Error ? error.message : String(error)}`);
  });
}

export async function audioState(): Promise<AudioState> {
  const { stdout } = await run(await helperPath(), [], { timeout: 10_000 });
  const parsed = JSON.parse(stdout) as Partial<AudioState>;
  const mic = Array.isArray(parsed.mic)
    ? parsed.mic.map((app) => ({ bundle: String(app?.bundle ?? ""), name: String(app?.name || app?.bundle || "不明なアプリ") }))
    : [];
  return { output: parsed.output ?? null, mic };
}

/**
 * An ID for the router the Mac is connected to: a hash of the default gateway's MAC address. macOS hides the
 * Wi-Fi name from processes without Location access, but the gateway's address is readable. Null off a router.
 */
export async function currentRouter(): Promise<string | null> {
  const route = await run("/sbin/route", ["-n", "get", "default"], { timeout: 5_000 }).catch(() => null);
  const gateway = route && /gateway:\s*(\d+\.\d+\.\d+\.\d+)/.exec(route.stdout)?.[1];
  if (!gateway) return null;
  const arp = await run("/usr/sbin/arp", ["-n", gateway], { timeout: 5_000 }).catch(() => null);
  const mac = arp && /\bat ([0-9a-f]{1,2}(?::[0-9a-f]{1,2}){5})\b/i.exec(arp.stdout)?.[1];
  if (!mac) return null;
  const normalized = mac
    .toLowerCase()
    .split(":")
    .map((octet) => octet.padStart(2, "0"))
    .join(":");
  return createHash("sha256").update(`chibi-voice router ${normalized}`).digest("hex").slice(0, 16);
}

/** The first app using a microphone whose bundle ID is, or extends, one in `apps`. */
export function microphoneUser(state: AudioState, apps: readonly string[]): MicrophoneApp | null {
  return state.mic.find((app) => apps.some((listed) => matches(app.bundle, listed))) ?? null;
}

/** The meeting app among the apps using a microphone, if any. */
export function meetingApp(state: AudioState, meetingApps: readonly string[]): MicrophoneApp | null {
  return microphoneUser(state, meetingApps);
}

/**
 * Whether to play a new row now. A meeting app with a microphone open always says no. Otherwise the sound has to
 * go to Bluetooth earphones, or (in "bluetooth-or-home") the Mac has to be on a router registered as home. A
 * dictation app with a microphone open makes the player wait for it to finish; other apps using one are ignored.
 */
export async function decide(
  mode: Exclude<AutoplayMode, "off">,
  homeRouters: readonly string[],
  meetingApps: readonly string[],
  dictationApps: readonly string[],
): Promise<Decision> {
  const state = await audioState();
  const meeting = meetingApp(state, meetingApps);
  if (meeting) return { play: false, reason: `会議中（${meeting.name} がマイクを使っています）` };
  const output = state.output?.name || "不明な出力先";
  const waitForMic = microphoneUser(state, dictationApps) !== null;
  if (state.output?.transport === "bluetooth") return { play: true, waitForMic, output };
  if (mode === "bluetooth") return { play: false, reason: `音の出力先が Bluetooth ではありません（${output}）` };
  const router = homeRouters.length > 0 ? await currentRouter() : null;
  if (router && homeRouters.includes(router)) return { play: true, waitForMic, output };
  return {
    play: false,
    reason:
      homeRouters.length > 0
        ? `音の出力先が Bluetooth ではなく、家でもありません（${output}）`
        : `音の出力先が Bluetooth ではなく、家も登録されていません（${output}）`,
  };
}
