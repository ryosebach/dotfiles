import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * chibi-tts, run from this plugin's own node_modules.
 *
 * Paseo bundles the server entry with esbuild as CommonJS and evaluates it, so a bundled chibi-runtime would
 * look for its .wasm next to `import.meta.url`, which is empty there. The runtime is therefore imported at
 * run time from its real files, found through the daemon's record of where this plugin is installed.
 */

type ChibiIndex = typeof import("chibi-runtime");
type ChibiTts = typeof import("chibi-runtime/tts");
type Speaker = Awaited<ReturnType<ChibiTts["load"]>>;

const PLUGIN_ID = "chibi-voice";
const VOICE = "mio";
/** The catalog names whose files the default chibi-tts Speaker reads: the voice model, the reader and its words. */
const MODEL_NAMES = ["chibi-tts", "chibi-yomi", "chibi-yomi:words"] as const;

function paseoHome(): string {
  return process.env.PASEO_HOME || join(homedir(), ".paseo");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function manifestId(directory: string): Promise<string | null> {
  try {
    const manifest: unknown = JSON.parse(await readFile(join(directory, "paseo-plugin.json"), "utf8"));
    return isRecord(manifest) && typeof manifest.id === "string" ? manifest.id : null;
  } catch {
    return null;
  }
}

let directoryLookup: Promise<string> | null = null;

/** The folder this plugin is installed from. Looked up once per plugin process; a failed lookup is tried again. */
export function pluginDirectory(): Promise<string> {
  directoryLookup ??= findPluginDirectory().catch((error: unknown) => {
    directoryLookup = null;
    throw error;
  });
  return directoryLookup;
}

/** The daemon's config entry whose folder holds this manifest and chibi-runtime. */
async function findPluginDirectory(): Promise<string> {
  const configPath = join(paseoHome(), "config.json");
  const config: unknown = JSON.parse(await readFile(configPath, "utf8"));
  const plugins = isRecord(config) && isRecord(config.plugins) ? config.plugins : {};
  // The usual installation ID first, then any other ID the folder may have been installed under.
  const entries = [plugins[PLUGIN_ID], ...Object.values(plugins)];
  for (const entry of entries) {
    const path = isRecord(entry) ? entry.path : undefined;
    if (typeof path !== "string") continue;
    if (!existsSync(join(path, "node_modules", "chibi-runtime", "package.json"))) continue;
    if ((await manifestId(path)) === PLUGIN_ID) return path;
  }
  throw new Error(
    `${configPath} names no folder of the ${PLUGIN_ID} plugin with chibi-runtime installed. ` +
      "Install the plugin from its folder and run npm install --ignore-scripts there.",
  );
}

/** Imports an ES module by its file URL, from inside a bundle that Paseo evaluates as CommonJS. */
async function importModule<Module>(url: string): Promise<Module> {
  try {
    return (await import(url)) as Module;
  } catch (error) {
    // Node can also require an ES module without top-level await, which chibi-runtime's are.
    try {
      return require(fileURLToPath(url)) as Module;
    } catch {
      throw error;
    }
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Keeps the model files under `models/`, laid out as the Hugging Face repositories are (<model>/<file>), so
 * that load reads them from disk instead of fetching about 10 MB each time. A missing or damaged file is
 * fetched again with chibi-runtime's own fetchModel, which checks its size and SHA-256 against the catalog.
 */
async function ensureModels(chibi: ChibiIndex, models: string): Promise<void> {
  for (const name of MODEL_NAMES) {
    const { entry, file } = chibi.resolve(name);
    const target = join(models, entry.name, file.file);
    if (existsSync(target)) {
      const bytes = await readFile(target);
      if (bytes.length === file.size && sha256(bytes) === file.sha256) continue;
      console.error(`[chibi-voice] ${target} does not match the catalog; fetching it again`);
      await rm(target, { force: true });
    }
    console.log(`[chibi-voice] fetching ${name} (${file.size} bytes) from Hugging Face`);
    const bytes = await chibi.fetchModel(name, { cache: false });
    await mkdir(dirname(target), { recursive: true });
    const partial = `${target}.${process.pid}.partial`;
    await writeFile(partial, bytes);
    await rename(partial, target);
  }
}

async function loadSpeaker(): Promise<Speaker> {
  const started = performance.now();
  const directory = await pluginDirectory();
  const runtime = join(directory, "node_modules", "chibi-runtime", "js");
  const chibi = await importModule<ChibiIndex>(pathToFileURL(join(runtime, "index.mjs")).href);
  const tts = await importModule<ChibiTts>(pathToFileURL(join(runtime, "tts.mjs")).href);
  const models = join(directory, "models");
  await ensureModels(chibi, models);
  const speaker = await tts.load("chibi-tts", { base: pathToFileURL(models).href, cache: false });
  if (!speaker.voices.includes(VOICE)) {
    throw new Error(`chibi-tts has no voice ${VOICE}; it has ${speaker.voices.join(", ")}`);
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(2);
  console.log(`[chibi-voice] chibi-tts loaded in ${seconds} s from ${directory} (Node ${process.version})`);
  return speaker;
}

let loading: Promise<Speaker> | null = null;

/** The one Speaker of this plugin process, loaded on first use. A failed load is tried again next time. */
export function speaker(): Promise<Speaker> {
  loading ??= loadSpeaker().catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

/** Starts loading in the background, so that the first press does not wait for it. Logs a failure. */
export function warmUp(): void {
  speaker().catch((error: unknown) => {
    console.error(`[chibi-voice] could not load chibi-tts: ${error instanceof Error ? error.stack : String(error)}`);
  });
}

/** A mono 16-bit PCM WAV file of the samples. */
export function wavFile(audio: Float32Array, sampleRate: number): Buffer {
  const data = Buffer.alloc(audio.length * 2);
  for (let i = 0; i < audio.length; i++) {
    const sample = Math.max(-1, Math.min(1, audio[i]));
    data.writeInt16LE(Math.round(sample * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** `text` spoken by mio at `speed`, as a WAV file. */
export async function synthesize(text: string, speed: number): Promise<{ wav: Buffer; seconds: number }> {
  const loaded = await speaker();
  const { audio, sampleRate } = loaded.speak(text, { voice: VOICE, speed });
  return { wav: wavFile(audio, sampleRate), seconds: audio.length / sampleRate };
}
