// The commentator's voice: text to speech through ElevenLabs, spoken into the
// match's voice room through the voip submodule.
//
// Settings come from the environment (`.env.local` works):
//
//   ELEVENLABS_API_KEY   required for a voice; without it, commentary is text only
//   ELEVENLABS_VOICE     a voice name (prefix ok) or ID; default "Daniel"
//   ELEVENLABS_MODEL     default eleven_flash_v2_5, the lowest-latency model
//
// Audio is 24 kHz end to end. ElevenLabs' raw 24 kHz PCM is encoded straight
// into 20 ms Opus frames: Opus packets decode at any rate, so browsers play
// them at 48 kHz without us resampling.

import OpusScript from "opusscript";
import { log, sleep } from "./match";

const API = "https://api.elevenlabs.io/v1";

/** ElevenLabs' premade broadcaster. Premade voices work on every plan. */
const DEFAULT_VOICE = "Daniel";

const SAMPLE_RATE = 24_000;
const FRAME_MS = 20;
const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000; // 480
const FRAME_BYTES = FRAME_SAMPLES * 2; // 16-bit mono
const BYTES_PER_MS = FRAME_BYTES / FRAME_MS;

/** voip's `flags` bit for the last frame of a stretch of speech. */
const FLAG_END = 1;

/**
 * Commentary delivery: lower stability lets the voice move with the drama, a
 * little style exaggeration adds colour, and a touch of speed keeps it moving.
 */
const VOICE_SETTINGS = {
  stability: 0.35,
  similarity_boost: 0.75,
  style: 0.4,
  use_speaker_boost: true,
  speed: 1.05,
};

/** A recorded sentence, ready to play. */
export type Speech = { pcm: Uint8Array; durationMs: number };

/** Sends one Opus frame to the voice room (`voip.send`). */
export type SendFrame = (
  seq: number,
  flags: number,
  data: Uint8Array,
) => Promise<unknown>;

export type Voice = {
  name: string;
  /** Text to audio. Takes about a second for a sentence. */
  record(text: string): Promise<Speech>;
  /** Speak into the room, in real time. Resolves as the last frame goes out. */
  play(speech: Speech): Promise<void>;
};

/** Connect to ElevenLabs, or return null (with a note why) for text only. */
export async function openVoice(send: SendFrame): Promise<Voice | null> {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    log("No ELEVENLABS_API_KEY, so commentary is text only.");
    return null;
  }
  const headers = { "xi-api-key": apiKey };
  const modelId = process.env.ELEVENLABS_MODEL ?? "eleven_flash_v2_5";
  const voice = await findVoice(
    headers,
    process.env.ELEVENLABS_VOICE ?? DEFAULT_VOICE,
  );
  log(`Speaking as ElevenLabs voice ${voice.name}.`);

  const opus = new OpusScript(SAMPLE_RATE, 1, OpusScript.Application.VOIP);
  opus.setBitrate(24_000);
  let seq = 0;

  return {
    name: voice.name,

    async record(text) {
      const res = await fetch(
        `${API}/text-to-speech/${voice.id}?output_format=pcm_${SAMPLE_RATE}`,
        {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({
            text,
            model_id: modelId,
            voice_settings: VOICE_SETTINGS,
          }),
        },
      );
      if (!res.ok) {
        throw new Error(`ElevenLabs ${res.status}: ${await res.text()}`);
      }
      const pcm = new Uint8Array(await res.arrayBuffer());
      return { pcm, durationMs: pcm.length / BYTES_PER_MS };
    },

    async play({ pcm }) {
      // Frames go out against a fixed start time, so timer jitter doesn't add
      // up to drift. Never faster than real time: voip rate-limits each
      // speaker, and listeners only buffer a few frames.
      const frames = Math.ceil(pcm.length / FRAME_BYTES);
      const start = performance.now();
      let rejected = 0;
      for (let i = 0; i < frames; i++) {
        const wait = start + i * FRAME_MS - performance.now();
        if (wait > 0) await sleep(wait);
        const frame = Buffer.alloc(FRAME_BYTES); // the last one zero-padded
        frame.set(pcm.subarray(i * FRAME_BYTES, (i + 1) * FRAME_BYTES));
        const data = new Uint8Array(opus.encode(frame, FRAME_SAMPLES));
        const flags = i === frames - 1 ? FLAG_END : 0;
        // A refused frame is just a dropped frame: never retry live audio.
        send(seq, flags, data).catch(() => rejected++);
        seq = (seq + 1) >>> 0;
      }
      if (rejected > 0) log(`${rejected} of ${frames} voice frames refused`);
    },
  };
}

/** A voice by ID, exact name, or name prefix ("daniel" finds "Daniel - …"). */
async function findVoice(
  headers: Record<string, string>,
  nameOrId: string,
): Promise<{ id: string; name: string }> {
  const res = await fetch(`${API}/voices`, { headers });
  if (!res.ok) {
    throw new Error(`ElevenLabs ${res.status}: ${await res.text()}`);
  }
  const { voices } = (await res.json()) as {
    voices: { voice_id: string; name: string }[];
  };
  const want = nameOrId.toLowerCase();
  const hit =
    voices.find((v) => v.voice_id === nameOrId) ??
    voices.find((v) => v.name.toLowerCase() === want) ??
    voices.find((v) => v.name.toLowerCase().startsWith(want));
  if (!hit) {
    const names = voices.map((v) => v.name).join(", ");
    throw new Error(`No ElevenLabs voice "${nameOrId}". Try one of: ${names}`);
  }
  return { id: hit.voice_id, name: hit.name };
}
