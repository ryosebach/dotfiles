import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** The chat row that shows a text to read aloud and a play button. */
export const SPEECH_ROW_KIND = "speech";
export const SPEECH_ROW_VERSION = 1;

/** A readout is a few short sentences; this cap only stops a runaway text from tying up the daemon. */
export const MAX_TEXT_LENGTH = 1000;

const speechText = z.string().trim().min(1).max(MAX_TEXT_LENGTH);

/**
 * What the daemon did about playing the row by itself on the Mac: played it, waits for a dictation to end, or
 * left it for the play button. Rows from before auto-play, and rows posted while it is off, have none.
 */
export const autoplayStatusSchema = z.object({
  state: z.enum(["played", "waiting", "skipped"]),
  note: z.string().max(200),
});
export type AutoplayStatus = z.output<typeof autoplayStatusSchema>;

export const speechRowSchema = z.object({ text: speechText, autoplay: autoplayStatusSchema.optional() });

/** Puts a speech row in an agent's chat, and plays it on the Mac when the auto-play conditions hold. */
export const postSpeechRpc = defineRpc({
  name: "speech.post",
  input: z.object({ agentId: z.string().min(1), text: speechText }),
  output: z.object({ id: z.string() }),
});

/** Speaks `text` on the daemon, in the voice, at the speed and with the readings set in Settings, and returns a 16-bit PCM WAV file. */
export const synthesizeRpc = defineRpc({
  name: "speech.synthesize",
  input: z.object({ text: speechText }),
  output: z.object({ base64: z.string(), mimeType: z.literal("audio/wav"), seconds: z.number() }),
});

/** The voices to choose from: mio, then those of the files in the plugin's models/voices/. */
export const listVoicesRpc = defineRpc({
  name: "voices.list",
  input: z.object({}),
  output: z.object({ voices: z.array(z.string()) }),
});

/** A word that is misread, with the reading to speak it with. */
export const wordSchema = z.object({ word: z.string().min(1), reading: z.string().min(1) });
export type Word = z.output<typeof wordSchema>;

/** A word to register, as it is to be saved, with the reason chibi-yomi cannot use it, or null where it can. */
export const checkWordRpc = defineRpc({
  name: "words.check",
  input: wordSchema,
  output: wordSchema.extend({ error: z.string().nullable() }),
});

/** An ID for the router the Mac is connected to (a hash of its MAC address), for telling home apart. */
export const currentPlaceRpc = defineRpc({
  name: "place.current",
  input: z.object({}),
  output: z.object({ router: z.string().nullable() }),
});

/** What the auto-play conditions see on the Mac right now, for Settings. */
export const autoplayStatusRpc = defineRpc({
  name: "autoplay.status",
  input: z.object({}),
  output: z.object({
    output: z.object({ name: z.string(), transport: z.string() }).nullable(),
    microphoneApps: z.array(z.object({ bundle: z.string(), name: z.string() })),
    atHome: z.boolean().nullable(),
    error: z.string().nullable(),
  }),
});

/** The voice until another is chosen in Settings, and in place of a chosen one whose file is gone. */
export const DEFAULT_VOICE = "mio";

/** Speaking speeds offered in Settings. chibi-tts's `speed` 1.2 makes a clip about 16% shorter. */
export const SPEEDS = ["0.9", "1.0", "1.1", "1.2", "1.3"] as const;

/** When the Mac running the daemon may play a new row by itself. */
export const AUTOPLAY_MODES = ["off", "bluetooth", "bluetooth-or-home"] as const;
export type AutoplayMode = (typeof AUTOPLAY_MODES)[number];

/**
 * Apps whose use of a microphone means a meeting: no row plays by itself while one of them has a microphone open.
 * A bundle ID also matches its helpers (com.google.Chrome matches com.google.Chrome.helper). Add a browser you
 * join meetings in from Settings.
 */
export const DEFAULT_MEETING_APPS = [
  "com.google.Chrome",
  "us.zoom.xos",
  "com.tinyspeck.slackmacgap",
  "com.microsoft.teams2",
  "com.apple.FaceTime",
];

/**
 * Dictation apps: while one of them has a microphone open, the player waits for it to finish before it plays.
 * Any other app that uses a microphone, such as a voice chat left open, neither stops nor delays a row.
 * None by default: like a browser used for meetings, the dictation app someone uses is theirs to add in Settings.
 */
export const DEFAULT_DICTATION_APPS: string[] = [];

/**
 * Kept on the daemon (in its plugin-settings folder, outside this repository), so every device sees the same
 * values. The values that describe one person's Mac, such as folders and apps, live here rather than in the code.
 */
export const voiceSettings = defineSettings({
  id: "voice",
  scope: "host",
  version: 1,
  schema: z.object({
    voice: z.string().min(1).default(DEFAULT_VOICE),
    speed: z.enum(SPEEDS).default("1.0"),
    /** Words that chibi-yomi misreads, with their readings in katakana. */
    words: z.array(wordSchema).default([]),
    autoplay: z.enum(AUTOPLAY_MODES).default("bluetooth-or-home"),
    /** Routers registered as home, by the ID that place.current gives. */
    homeRouters: z.array(z.string()).default([]),
    meetingApps: z.array(z.string()).default(DEFAULT_MEETING_APPS),
    dictationApps: z.array(z.string()).default(DEFAULT_DICTATION_APPS),
    /** Agents working in these folders, or below them, get read_aloud. "~/" means the home folder. None by default. */
    toolFolders: z.array(z.string()).default([]),
  }),
});
export type VoiceSettings = z.output<typeof voiceSettings.schema>;

/** The sentence `/chibi-voice` posts when it gets no text. */
export const SAMPLE_TEXT = "おはようございます。今日は会議が2件で、最初は10時半からの定例です。やることは3つあります。";
