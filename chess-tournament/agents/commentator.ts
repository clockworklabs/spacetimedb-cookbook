// The voice on air for one match: tells the crowd the story of the game, one
// sentence at a time.
//
//   pnpm commentator <match_id>
//
// It speaks each sentence into the match's voice room (through ElevenLabs and
// the voip submodule), posting its text as the audio starts. As a sentence
// nears its end it looks at the match again. If anything has happened (a move,
// the result) it's told about all of it before the next sentence; if not, it's
// simply told to carry on. Either way the conversation only ever grows at the end, so the
// model's prompt cache stays warm and each new sentence is cheap.
//
// When nothing happens for a while it doesn't ramble forever: after a few
// sentences without news it falls quiet, until the next move or the dead-air
// clock, whichever comes first.

import type { Agent } from "@strands-agents/sdk";
import type { DbConnection } from "../src/module_bindings";
import type { Match, Move, User } from "../src/module_bindings/types";
import { describeResult, displayName, moveLabel } from "../src/game";
import { unlessChanged } from "./shared/change-signal";
import { chessAgent, trimHistory } from "./shared/model";
import { openVoice, type Speech, type Voice } from "./shared/voice";
import {
  duration,
  log,
  matchGone,
  movesOf,
  openMatch,
  postComment,
  runAgent,
  sleep,
  stop,
  takeTurns,
} from "./shared/match";

function systemPrompt(white: string, black: string) {
  return `You are the live commentator on a chess match between ${white}, playing White, and ${black}, playing Black. You are talking to the crowd watching it. Your job is to tell the story of the game as it unfolds: the players, the tension, the turning points.

You speak one sentence at a time. Each message you receive is a note from your producer: either what has happened since your last sentence, or simply a cue to carry on.

Reply with exactly one spoken sentence, in the present tense, that follows on naturally from what you said before. No headings, lists, quotation marks or stage directions.

- Build on what you have already said. Don't repeat yourself.
- Only mention moves that your producer has told you about. Never invent moves, players or events.
- When there's no news, carry on the thread: the player's long think, what's at stake, the story so far.

Keep the tone tense, fascinating, puzzling, curious, intriguing. We're drawing the listener into a story of two great players, but this isn't a breathless boxing match - it's a pitting of one intellect against the other.
`;
}

/** How fast the commentator talks, for pacing when there's no audio. */
const WORDS_PER_SECOND = 2.5;

/** Sentences in a row without news before the commentator falls quiet. */
const QUIET_AFTER = 3;

/** How long the commentator may stay quiet before it must say something. */
const DEAD_AIR_MS = 20_000;

/** Thinking time worth mentioning. */
const LONG_THINK_MS = 15_000;

/** History limit, in messages: two per sentence. */
const MAX_HISTORY = 80;

/** What the commentator has already been told about. */
type Told = { moveCount: number; result: boolean };

type Snapshot = { match: Match; moves: Move[]; users: User[] };

async function main() {
  const { conn, matchId, changed } = await openMatch("commentator");

  const start = snapshot(conn, matchId);
  if (!start) return void matchGone(matchId);
  const white = displayName(start.users, start.match.white);
  const black = displayName(start.users, start.match.black);

  // One agent for the whole broadcast: its history is its memory.
  const agent = chessAgent(systemPrompt(white, black));

  // Named, so the voice panel shows who's talking.
  await conn.reducers.setName({ name: "Commentator" });
  const voice = await openVoice((seq, flags, data) =>
    conn.reducers.voip.send({ seq, flags, data }),
  );
  if (voice) await conn.reducers.joinVoice({ matchId });
  const air = onAir(conn, matchId, voice);
  let told: Told = { moveCount: 0, result: false };
  let sentencesWithoutNews = 0;

  await takeTurns(changed, async (nextChange) => {
    const s = snapshot(conn, matchId);
    if (!s) return matchGone(matchId);

    // Comments are pinned to a move, so there's nothing to talk about yet.
    if (s.moves.length === 0) return nextChange;

    const news = hasNews(s, told);
    if (!news && sentencesWithoutNews >= QUIET_AFTER) {
      const rang = await unlessChanged(
        sleep(DEAD_AIR_MS).then(() => true),
        nextChange,
      );
      if (rang) {
        log("Dead air! Saying something anyway…");
        // One more sentence, then quiet again.
        sentencesWithoutNews = QUIET_AFTER - 1;
      }
      return;
    }

    // Everything in this snapshot is what we're about to talk about. Anything
    // that arrives while we speak waits for the next sentence.
    const started = Date.now();
    const prompt = news
      ? briefing(s, told, white, black)
      : carryOn(s, white, black);
    const sentence = await write(agent, prompt);
    trimHistory(agent, MAX_HISTORY);
    told = { moveCount: s.moves.length, result: !!s.match.result };
    sentencesWithoutNews = news ? 0 : sentencesWithoutNews + 1;

    const speech = voice && (await record(voice, sentence));
    const said = air.say(s.moves.at(-1)!.id, sentence, speech);
    if (s.match.result) {
      await said;
      return stop("Signed off. Done.");
    }

    // The next sentence will take about as long to prepare as this one did,
    // so start on it that much before everything queued has been said.
    await sleep(air.remaining() - (Date.now() - started));
  });

  conn.disconnect();
}

function snapshot(conn: DbConnection, matchId: bigint): Snapshot | null {
  const match = conn.db.match.id.find(matchId);
  if (!match) return null;
  return {
    match,
    moves: movesOf(conn, matchId),
    users: [...conn.db.user.iter()],
  };
}

function hasNews(s: Snapshot, told: Told) {
  return s.moves.length > told.moveCount || (!!s.match.result && !told.result);
}

/** A run of moves as it's normally written: "4. dxe5 Bxf3 5. Qxf3". */
function moveSequence(moves: Move[]) {
  return moves
    .map((m, i) =>
      m.moveIndex % 2 === 1 && i > 0 ? m.algebraicNotation : moveLabel(m),
    )
    .join(" ");
}

const millis = (t: { microsSinceUnixEpoch: bigint }) =>
  Number(t.microsSinceUnixEpoch / 1000n);

/** The producer's note: everything new since the last sentence. */
function briefing(s: Snapshot, told: Told, white: string, black: string) {
  const { match, moves, users } = s;
  const lines: string[] = [];

  if (told.moveCount === 0) {
    lines.push(`You're on air. Welcome the crowd.`);
    lines.push(`Moves so far: ${moveSequence(moves)}`);
  } else if (moves.length > told.moveCount) {
    lines.push(`New moves: ${moveSequence(moves.slice(told.moveCount))}`);
  }

  if (match.result) {
    lines.push(
      `The game is over: ${describeResult(match, users)}. Sign off the broadcast.`,
    );
  } else {
    lines.push(toMove(s, white, black));
  }

  return lines.join("\n");
}

/** The producer's note when nothing has happened. */
function carryOn(s: Snapshot, white: string, black: string) {
  return `No new moves since your last sentence. Carry on.\n${toMove(s, white, black)}`;
}

/** Who is to move, and how long they've been at it if that's worth saying. */
function toMove({ moves }: Snapshot, white: string, black: string) {
  const player =
    moves.length % 2 === 0
      ? `${white}, playing White,`
      : `${black}, playing Black,`;
  const thinking = Date.now() - millis(moves.at(-1)!.playedAt);
  // A few seconds' thought isn't news, and the model reads small numbers as
  // time left on the clock.
  return thinking < LONG_THINK_MS
    ? `${player} is to move.`
    : `${player} is to move and has spent ${duration(thinking)} on it so far.`;
}

/** How long a sentence takes to say aloud. */
function speakingTime(sentence: string) {
  const words = sentence.split(/\s+/).filter(Boolean).length;
  return (words / WORDS_PER_SECOND) * 1000;
}

/** Brief the commentator, and return the next sentence it says on air. */
async function write(agent: Agent, prompt: string): Promise<string> {
  log(`Producer:\n${prompt}`);
  const started = Date.now();
  const sentence = String(await agent.invoke(prompt)).trim();
  log(`Written in ${duration(Date.now() - started)}: ${sentence}`);
  return sentence;
}

/** The sentence as audio, or null if ElevenLabs fails: it still goes out as text. */
async function record(voice: Voice, sentence: string): Promise<Speech | null> {
  const started = Date.now();
  try {
    const speech = await voice.record(sentence);
    log(
      `Recorded in ${duration(Date.now() - started)}: ${duration(speech.durationMs)} of audio`,
    );
    return speech;
  } catch (err) {
    log(`Could not record: ${(err as Error).message}`);
    return null;
  }
}

/**
 * The commentator's mouth. Sentences go on air one after another, never
 * overlapping, each one's text posted as its audio starts. Without a voice, a
 * sentence still takes as long as it would to say, so the pacing is the same.
 */
function onAir(conn: DbConnection, matchId: bigint, voice: Voice | null) {
  let queue = Promise.resolve();
  let freeAt = Date.now();

  return {
    /** Queue a sentence. Resolves once it has been said. */
    say(moveId: bigint, text: string, speech: Speech | null): Promise<void> {
      const length = speech?.durationMs ?? speakingTime(text);
      freeAt = Math.max(freeAt, Date.now()) + length;
      queue = queue
        .then(async () => {
          await postComment(
            conn,
            conn.reducers.postCommentary({ matchId, moveId, text }),
          );
          if (voice && speech) await voice.play(speech);
          else await sleep(length);
        })
        // One sentence failing mustn't silence the rest of the broadcast.
        .catch((err) => log(`Could not speak: ${(err as Error).message}`));
      return queue;
    },
    /** How long until everything queued has been said. */
    remaining: () => freeAt - Date.now(),
  };
}

runAgent(main);
