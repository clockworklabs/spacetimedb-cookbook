// The commentator's voice: text to MP3 through ElevenLabs.
//
// Settings come from the environment (`.env.local` works):
//
//   ELEVENLABS_API_KEY   required for a voice; without it, commentary is text only
//   ELEVENLABS_VOICE     a voice name (prefix ok) or ID; default "Daniel"
//   ELEVENLABS_MODEL     default eleven_flash_v2_5, the lowest-latency model

import { log } from "./match";

const API = "https://api.elevenlabs.io/v1";

/** ElevenLabs' premade broadcaster. Premade voices work on every plan. */
const DEFAULT_VOICE = "Daniel";

/** Constant bit rate, so the length of the audio follows from its size. */
const OUTPUT_FORMAT = "mp3_22050_32";
const BYTES_PER_MS = 32_000 / 8 / 1000;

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

export type Speech = { mp3: Uint8Array; durationMs: number };

export type Voice = {
  name: string;
  say(text: string): Promise<Speech>;
};

/** Connect to ElevenLabs, or return null (with a note why) for text only. */
export async function openVoice(): Promise<Voice | null> {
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

  return {
    name: voice.name,
    async say(text) {
      const res = await fetch(
        `${API}/text-to-speech/${voice.id}?output_format=${OUTPUT_FORMAT}`,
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
      const mp3 = new Uint8Array(await res.arrayBuffer());
      return { mp3, durationMs: mp3.length / BYTES_PER_MS };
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
