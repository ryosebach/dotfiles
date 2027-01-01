import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Speaker } from "chibi-runtime/tts";
import { DEFAULT_VOICE, type VoiceSettings, type Word } from "../shared/speech";
import { leveled } from "./level";
import { katakana, usableWords } from "./words";

/**
 * chibi-tts, run from this plugin's own node_modules.
 *
 * Paseo bundles the server entry with esbuild as CommonJS and evaluates it, so a bundled chibi-runtime would
 * look for its .wasm next to `import.meta.url`, which is empty there. The runtime is therefore imported at
 * run time from its real files, found through the daemon's record of where this plugin is installed.
 */

type ChibiIndex = typeof import("chibi-runtime");
type ChibiTts = typeof import("chibi-runtime/tts");

const PLUGIN_ID = "chibi-voice";
/** The folder under models/ for voice files that are not chibi-tts's own, such as those made with its add-voice. */
const EXTRA_VOICES = "voices";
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

interface Chibi {
  tts: ChibiTts;
  models: string;
  /** chibi-tts's own voices, read by chibi-yomi. */
  speaker: Speaker;
}

async function loadChibi(): Promise<Chibi> {
  const started = performance.now();
  const directory = await pluginDirectory();
  const runtime = join(directory, "node_modules", "chibi-runtime", "js");
  const chibi = await importModule<ChibiIndex>(pathToFileURL(join(runtime, "index.mjs")).href);
  const tts = await importModule<ChibiTts>(pathToFileURL(join(runtime, "tts.mjs")).href);
  const models = join(directory, "models");
  await ensureModels(chibi, models);
  const speaker = await tts.load("chibi-tts", { base: pathToFileURL(models).href, cache: false });
  if (!speaker.voices.includes(DEFAULT_VOICE)) {
    throw new Error(`chibi-tts has no voice ${DEFAULT_VOICE}; it has ${speaker.voices.join(", ")}`);
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(2);
  console.log(`[chibi-voice] chibi-tts loaded in ${seconds} s from ${directory} (Node ${process.version})`);
  return { tts, models, speaker };
}

let loading: Promise<Chibi> | null = null;

/** The one chibi-tts of this plugin process, loaded on first use. A failed load is tried again next time. */
function chibi(): Promise<Chibi> {
  loading ??= loadChibi().catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

/** The Speakers of the files in models/voices/, by file name, each loaded once. A failed load is tried again. */
const extraSpeakers = new Map<string, Promise<Speaker>>();

/** The Speaker of a file in models/voices/. It shares chibi-yomi with chibi-tts's own, so it adds only the voice model. */
function extraSpeaker({ tts, models, speaker }: Chibi, file: string): Promise<Speaker> {
  let extra = extraSpeakers.get(file);
  if (!extra) {
    extra = readFile(join(models, EXTRA_VOICES, file)).then((bytes) =>
      tts.load(new Uint8Array(bytes), { reader: speaker.reader }),
    );
    extraSpeakers.set(file, extra);
    extra.catch(() => extraSpeakers.delete(file));
  }
  return extra;
}

/** The files in models/voices/, or none where there is no such folder. */
async function extraFiles(models: string): Promise<string[]> {
  const files = await readdir(join(models, EXTRA_VOICES)).catch(() => []);
  return files.filter((file) => file.endsWith(".gguf")).sort();
}

/**
 * The voices on offer, each with the Speaker that has it: mio, then the new ones of each file in models/voices/. Of
 * chibi-tts's own voices, which every such file has too, only mio is offered. The folder is read each time, so a file
 * put there shows up without a reload. One that cannot be loaded is logged and left out.
 */
async function voices(): Promise<Map<string, Speaker>> {
  const loaded = await chibi();
  const own = loaded.speaker;
  const found = new Map<string, Speaker>([[DEFAULT_VOICE, own]]);
  for (const file of await extraFiles(loaded.models)) {
    try {
      const speaker = await extraSpeaker(loaded, file);
      for (const name of speaker.voices) if (!own.voices.includes(name) && !found.has(name)) found.set(name, speaker);
    } catch (error) {
      console.error(`[chibi-voice] could not load the voice file ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return found;
}

/** The voices to choose from in Settings. */
export async function listVoices(): Promise<string[]> {
  return [...(await voices()).keys()];
}

/** Starts loading in the background, so that the first press does not wait for it. Logs a failure. */
export function warmUp(): void {
  chibi().catch((error: unknown) => {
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

/** A word to register, as it is to be saved, with the reason chibi-yomi cannot use it, or null where it can. */
export async function checkWord({ word, reading }: Word): Promise<Word & { error: string | null }> {
  const { speaker } = await chibi();
  const typed = { word: word.trim(), reading: katakana(reading) };
  return { ...typed, error: speaker.reader.word_error(typed.word, typed.reading) ?? null };
}

/**
 * `text` in the voice, at the speed and with the readings set in Settings, as a WAV file that is as loud in every voice.
 * A voice whose file is gone gives way to mio.
 */
export async function synthesize(
  text: string,
  { voice, speed, words }: Pick<VoiceSettings, "voice" | "speed" | "words">,
): Promise<{ wav: Buffer; seconds: number }> {
  const own = (await chibi()).speaker;
  const chosen = voice === DEFAULT_VOICE ? own : (await voices()).get(voice);
  if (!chosen) console.error(`[chibi-voice] there is no voice ${voice}; speaking with ${DEFAULT_VOICE}`);
  const { audio, sampleRate } = (chosen ?? own).speak(text, {
    voice: chosen ? voice : DEFAULT_VOICE,
    speed: Number(speed),
    words: usableWords(own.reader, words),
  });
  return { wav: wavFile(leveled(audio, sampleRate), sampleRate), seconds: audio.length / sampleRate };
}
