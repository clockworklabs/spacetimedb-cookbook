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

import type { Agent } from "@strands-agents/sdk";
import type { DbConnection } from "../src/module_bindings";
import type { Comment, Match, Move, User } from "../src/module_bindings/types";
import { describeResult, displayName, moveLabel } from "../src/game";
import { unlessChanged } from "./shared/change-signal";
import { chessAgent } from "./shared/model";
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
  noteIds: ReadonlySet<bigint>;
  result: boolean;
};

type Snapshot = {
  match: Match;
  moves: Move[];
  notes: Comment[];
  users: User[];
};

async function main() {
  const { conn, matchId, changed } = await openMatch("commentator", [
    "match",
    "move",
    "comment",
  ]);

  // One agent for the whole broadcast: its history is its memory.
  const agent = chessAgent(SYSTEM_PROMPT);
  let told = toldBeforeAir(snapshot(conn, matchId));
  const deadAir = deadAirClock();

  await takeTurns(changed, async (nextChange) => {
    const s = snapshot(conn, matchId);
    if (!s) return matchGone(matchId);

    // Comments are pinned to a move, so there's nothing to talk about yet.
    if (s.moves.length === 0) return nextChange;

    if (!hasNews(s, told) && !deadAir.expired()) {
      return deadAir.expiresOr(nextChange);
    }

    // Everything in this snapshot is what we're about to talk about. Anything
    // that arrives while we speak waits for the next line.
    const line = await speak(agent, briefing(s, told));
    told = toldAll(s);
    await postCommentary(conn, matchId, lastMove(s).id, line);
    deadAir.reset();

    if (s.match.result) return stop("Signed off. Done.");
  });

  conn.disconnect();
}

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

/**
 * Researcher's notes from before we came on air are old news, except any
 * about the position we're starting from.
 */
function toldBeforeAir(start: Snapshot | null): Told {
  const latestMoveId = start?.moves.at(-1)?.id;
  return {
    moveCount: 0,
    noteIds: new Set(
      (start?.notes ?? [])
        .filter((n) => n.moveId !== latestMoveId)
        .map((n) => n.id),
    ),
    result: false,
  };
}

/** Once briefed on a snapshot, the commentator has been told all of it. */
function toldAll(s: Snapshot): Told {
  return {
    moveCount: s.moves.length,
    noteIds: new Set(s.notes.map((n) => n.id)),
    result: !!s.match.result,
  };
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

/** The producer's note: everything new since the commentator last spoke. */
function briefing(s: Snapshot, told: Told): string {
  const { match, moves, users } = s;
  const white = displayName(users, match.white);
  const black = displayName(users, match.black);
  const firstLine = told.moveCount === 0;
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
    const thinking = Date.now() - millis(moves.at(-1)!.playedAt);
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

const lastMove = (s: Snapshot) => s.moves.at(-1)!;

/** How long the commentator has been quiet, against the dead-air limit. */
function deadAirClock() {
  // Before the first line this is 0, so the clock has long expired and we
  // speak as soon as there is a move to speak about.
  let lastSpokeAt = 0;
  const remaining = () => DEAD_AIR_MS - (Date.now() - lastSpokeAt);

  return {
    expired: () => remaining() <= 0,
    reset: () => {
      lastSpokeAt = Date.now();
    },
    /** Wait for the clock to run out, unless `change` comes first. */
    async expiresOr(change: Promise<void>) {
      const rang = await unlessChanged(
        sleep(remaining()).then(() => true),
        change,
      );
      if (rang) log("Dead air! Saying something anyway…");
    },
  };
}

/** Brief the commentator, and return what it says on air. */
async function speak(agent: Agent, prompt: string): Promise<string> {
  log(`Producer:\n${prompt}`);
  const started = Date.now();
  const line = String(await agent.invoke(prompt)).trim();
  log(`On air after ${duration(Date.now() - started)}:\n\n${line}\n`);
  return line;
}

async function postCommentary(
  conn: DbConnection,
  matchId: bigint,
  moveId: bigint,
  text: string,
) {
  await postComment(
    conn,
    conn.reducers.postCommentary({ matchId, moveId, text }),
  );
}

runAgent(main);
