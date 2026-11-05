// The voice on air for one match: tells the crowd the story of the game,
// weaving in the researcher's notes, and never allowing dead air.
//
//   pnpm commentator <match_id>
//
// Where the trivia agent is forgetful and drops a question the moment the game
// moves on, the commentator is the opposite on both counts:
//
// - It remembers. One agent for the whole broadcast, so it knows what it has
//   already said and builds on it.
// - It never stops mid-sentence. While it speaks, news piles up; when it
//   finishes, it picks up everything that arrived in one go.
//
// Between lines it waits on two things: news (a move, a researcher's note, the
// result), or the dead-air clock. Whichever comes first makes it speak, so if
// nothing happens it still has to say *something*.

import { Agent, SlidingWindowConversationManager } from "@strands-agents/sdk";
import type { DbConnection } from "../src/module_bindings";
import type { Comment, Match, Move, User } from "../src/module_bindings/types";
import { describeResult, displayName, moveLabel } from "../src/game";
import { changeSignal } from "./shared/change-signal";
import { ollamaModel } from "./shared/model";
import { connect, target } from "./shared/spacetime";
import {
  log,
  movesOf,
  parseMatchId,
  postComment,
  subscribeToMatch,
} from "./shared/match";

const MODEL_ID = "qwen3.5:9b-q4_K_M";
const SYSTEM_PROMPT = `You are the live commentator on a chess match, talking to the crowd watching it. Your job is to tell the story of the game as it unfolds: the players, the tension, the turning points.

Each message you receive is a note from your producer: what has happened since you last spoke, any notes from your researcher, and how long the player to move has been thinking.

Reply with exactly what you say on air next: one to three spoken sentences, in the present tense. No headings, lists, quotation marks or stage directions.

- Build on what you have already said. Don't repeat yourself.
- Only mention moves that your producer has told you about. Never invent moves, players or events.
- Use your researcher's notes when they help the story, in your own words. Never mention the researcher. They are an invisible assistant. What you see as their advice, the audience only experiences as your boundless knowledge of the game.
- If nothing has happened, fill the silence anyway: the player's long think, what's at stake, the story so far. Dead air is the one thing you must never allow.

Keep the tone tense, fascinating, puzzling, curious, intriguing. We're drawing the listener into a story of two great players, but this isn't a breathless boxing match - it's a pitting of one intellect against the other.
`;

/** How long the commentator may stay quiet before it must say something. */
const DEAD_AIR_MS = 20_000;

/** Thinking time worth mentioning. */
const LONG_THINK_MS = 15_000;

/** What the commentator has already been told about. */
type Told = {
  moveCount: number;
  noteIds: Set<bigint>;
  result: boolean;
};

type Snapshot = {
  match: Match;
  moves: Move[];
  notes: Comment[];
  users: User[];
};

function snapshot(conn: DbConnection, matchId: bigint): Snapshot | null {
  const match = conn.db.match.id.find(matchId);
  if (!match) return null;
  return {
    match,
    moves: movesOf(conn, matchId),
    notes: [...conn.db.comment.iter()]
      .filter((c) => c.matchId === matchId && c.persona.tag === "Trivia")
      .sort((a, b) =>
        Number(
          a.postedAt.microsSinceUnixEpoch - b.postedAt.microsSinceUnixEpoch,
        ),
      ),
    users: [...conn.db.user.iter()],
  };
}

function newNotes(s: Snapshot, told: Told) {
  return s.notes.filter((n) => !told.noteIds.has(n.id));
}

function hasNews(s: Snapshot, told: Told) {
  return (
    s.moves.length > told.moveCount ||
    newNotes(s, told).length > 0 ||
    (!!s.match.result && !told.result)
  );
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

function duration(ms: number) {
  const seconds = Math.round(ms / 1000);
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** The producer's note: everything new since the commentator last spoke. */
function briefing(s: Snapshot, told: Told, firstLine: boolean): string {
  const { match, moves, users } = s;
  const white = displayName(users, match.white);
  const black = displayName(users, match.black);
  const lines: string[] = [];

  if (firstLine) {
    lines.push(
      `You're on air for match #${match.id}: ${white}, playing White, against ${black}, playing Black. Welcome the crowd.`,
    );
  }

  const fresh = moves.slice(told.moveCount);
  if (fresh.length > 0) {
    const label = firstLine ? "Moves so far" : "New moves";
    lines.push(`${label}: ${moveSequence(fresh)}`);
  } else {
    lines.push("No new moves since you last spoke.");
  }

  for (const note of newNotes(s, told)) {
    const move = moves.find((m) => m.id === note.moveId);
    const about = move ? ` (about the game after ${moveLabel(move)})` : "";
    lines.push(`Researcher's note${about}: ${note.text}`);
  }

  if (match.result) {
    lines.push(
      `The game is over: ${describeResult(match, users)}. Sign off the broadcast.`,
    );
  } else {
    const whiteToMove = moves.length % 2 === 0;
    const player = whiteToMove
      ? `${white}, playing White,`
      : `${black}, playing Black,`;
    const thinking = Date.now() - millis(moves[moves.length - 1].playedAt);
    // A few seconds' thought isn't news, and the model reads small numbers
    // as time left on the clock.
    lines.push(
      thinking < LONG_THINK_MS
        ? `${player} is to move.`
        : `${player} is to move and has spent ${duration(thinking)} on it so far.`,
    );
  }

  return lines.join("\n");
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
}

async function main() {
  const matchId = parseMatchId("commentator");
  const conn = await connect("commentator");
  log(
    `Connected to ${target} as ${conn.identity!.toHexString()}; commentating on match #${matchId}`,
  );

  const changed = changeSignal();
  conn.db.match.onInsert(changed.notify);
  conn.db.match.onUpdate(changed.notify);
  conn.db.match.onDelete(changed.notify);
  conn.db.move.onInsert(changed.notify);
  conn.db.comment.onInsert(changed.notify);

  await subscribeToMatch(conn, matchId);

  // One agent for the whole broadcast: this is its memory, trimmed to the
  // most recent exchanges. (Not `pinFirst`, to keep the opening exchange: in
  // SDK 1.23 that stops the window trimming anything at all.)
  const agent = new Agent({
    model: ollamaModel({ modelId: MODEL_ID }),
    systemPrompt: SYSTEM_PROMPT,
    conversationManager: new SlidingWindowConversationManager({
      windowSize: 40,
    }),
    printer: false,
  });

  // Researcher's notes from before we came on air are old news, except any
  // about the position we're starting from.
  const start = snapshot(conn, matchId);
  const latestMoveId = start?.moves[start.moves.length - 1]?.id;
  const told: Told = {
    moveCount: 0,
    noteIds: new Set(
      (start?.notes ?? [])
        .filter((n) => n.moveId !== latestMoveId)
        .map((n) => n.id),
    ),
    result: false,
  };

  // Posting is fire-and-forget: the commentator moves on to its next line
  // without waiting for the crowd to hear the last one. We only wait for
  // stragglers on the way out.
  const posting = new Set<Promise<unknown>>();
  const shutdown = async (code: number) => {
    await Promise.allSettled(posting);
    conn.disconnect();
    process.exit(code);
  };
  process.on("SIGINT", () => void shutdown(130));

  let lastSpokeAt = 0;
  let onAir = false;

  while (true) {
    // Take the next-change promise before reading state, so nothing that
    // arrives while we work can slip past unnoticed.
    const nextChange = changed.next();
    const s = snapshot(conn, matchId);

    if (!s) {
      log(`Match #${matchId} does not exist (or was cancelled).`);
      break;
    }
    if (s.moves.length === 0) {
      // Comments are pinned to a move, so there's nothing to talk about yet.
      await nextChange;
      continue;
    }

    const quietFor = Date.now() - lastSpokeAt;
    if (onAir && !hasNews(s, told) && quietFor < DEAD_AIR_MS) {
      const woken = await Promise.race([
        nextChange.then(() => "news" as const),
        sleep(DEAD_AIR_MS - quietFor).then(() => "clock" as const),
      ]);
      if (woken === "clock") log("Dead air! Saying something anyway…");
      continue;
    }

    // Everything in this snapshot is what we're about to talk about. Anything
    // that arrives while we speak waits for the next line.
    const prompt = briefing(s, told, !onAir);
    told.moveCount = s.moves.length;
    for (const note of s.notes) told.noteIds.add(note.id);
    told.result = !!s.match.result;

    log(`Producer:\n${prompt}`);
    const started = Date.now();
    const line = String(await agent.invoke(prompt)).trim();
    log(`On air after ${duration(Date.now() - started)}:\n\n${line}\n`);

    const moveId = s.moves[s.moves.length - 1].id;
    const post = postComment(
      conn,
      conn.reducers.postCommentary({ matchId, moveId, text: line }),
    );
    posting.add(post);
    void post.finally(() => posting.delete(post));

    lastSpokeAt = Date.now();
    onAir = true;

    if (s.match.result) {
      log("Signed off. Done.");
      break;
    }
  }

  await shutdown(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
