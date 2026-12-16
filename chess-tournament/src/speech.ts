import { useCallback, useEffect, useRef } from "react";
import { useTable } from "spacetimedb/react";
import { tables } from "./module_bindings";
import type { CommentaryAudio } from "./module_bindings/types";

// Plays the commentator's voice. The agent records each sentence through
// ElevenLabs and broadcasts it on the `commentary_audio` event table, which
// delivers lines as they're said and never replays old ones.

/** Plays MP3 clips one after another, never overlapping. */
function audioQueue() {
  const audio = new Audio();
  const pending: string[] = [];
  let playing = false;

  function playNext() {
    if (audio.src) URL.revokeObjectURL(audio.src);
    const url = pending.shift();
    playing = url !== undefined;
    if (!url) return;
    audio.src = url;
    audio.play().catch((err) => {
      console.warn("Could not play commentary:", err);
      playNext();
    });
  }
  audio.onended = playNext;

  return {
    push(mp3: Uint8Array) {
      const blob = new Blob([mp3 as BlobPart], { type: "audio/mpeg" });
      pending.push(URL.createObjectURL(blob));
      if (!playing) playNext();
    },
    stop() {
      audio.pause();
      pending.splice(0).forEach(URL.revokeObjectURL);
      playing = false;
    },
  };
}

/** Play the match's commentary as it's said, while `enabled`. */
export function useCommentaryVoice(matchId: bigint, enabled: boolean) {
  const queue = useRef<ReturnType<typeof audioQueue> | null>(null);

  // Made when sound is switched on, right after the click that lets the
  // browser play audio at all. Switching off, or leaving, stops mid-sentence.
  useEffect(() => {
    if (!enabled) return;
    queue.current = audioQueue();
    return () => {
      queue.current?.stop();
      queue.current = null;
    };
  }, [enabled]);

  const onInsert = useCallback(
    (row: CommentaryAudio) => queue.current?.push(row.mp3),
    [],
  );
  // Subscribed only while sound is on, so muted viewers don't download it.
  useTable(
    tables.commentaryAudio.where((r) => r.matchId.eq(matchId)),
    {
      onInsert,
      enabled,
    },
  );
}
