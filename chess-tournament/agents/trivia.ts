// Watches one match and asks a forgetful chess-historian agent for a piece of
// trivia about the game so far, each time the game changes.
//
//   pnpm trivia <match_id>
//
// The process is always waiting on one of two things: the next change to the
// game, or the agent's answer about the current position. Whichever arrives
// first wins. If the game moves on before the agent answers, the answer would
// be about a stale position, so we cancel the request and start again.

import type { DbConnection } from "../src/module_bindings";
import { replay, shortResult } from "../src/game";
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
  stop,
  takeTurns,
} from "./shared/match";

const SYSTEM_PROMPT =
  "You are a chess expert who has a great grasp of the history of the game and its trivia. If you're given a game, you either come up with an interesting fact about it, in one paragraph, or simply say 'Pass'.";

type Game = {
  moveCount: number;
  /** The latest move: the one a comment on this position is pinned to. */
  lastMoveId: bigint | null;
  prompt: string;
  finished: boolean;
};

async function main() {
  // Not "comment": the commentator's posts would wake us and cancel the
  // question in flight.
  const { conn, matchId, changed } = await openMatch("trivia", [
    "match",
    "move",
  ]);

  let lastAsked: string | null = null;

  await takeTurns(changed, async (nextChange) => {
    const game = currentGame(conn, matchId);
    if (!game) return matchGone(matchId);

    const unasked = game.moveCount > 0 && game.prompt !== lastAsked;
    if (unasked) {
      const answer = await askUnlessChanged(game, nextChange);
      // The game moved on mid-question: ask about the new position instead.
      if (answer === null) return;

      lastAsked = game.prompt;
      if (isPass(answer)) log("Agent passed; nothing to post.");
      else await postTrivia(conn, matchId, game.lastMoveId!, answer);
    }

    if (game.finished) return stop("Game over and commented on. Done.");
    await nextChange;
  });

  conn.disconnect();
}

/** Read the current state of the match from the client cache. */
function currentGame(conn: DbConnection, matchId: bigint): Game | null {
  const match = conn.db.match.id.find(matchId);
  if (!match) return null;
  const moves = movesOf(conn, matchId);
  const chess = replay(moves);

  const result = shortResult(match);
  if (result) {
    chess.setHeader(
      "Result",
      result.replace("–", "-").replace("½-½", "1/2-1/2"),
    );
  }
  const status = match.result
    ? `The game is over: ${match.result.outcome.tag} by ${match.result.reason.tag}.`
    : "The game is still in progress.";

  return {
    moveCount: moves.length,
    lastMoveId: moves.at(-1)?.id ?? null,
    // Just the movetext. chess.js always emits the standard PGN headers filled
    // with "?" placeholders, which the model reads as missing information, and
    // the in-progress result marker "*", which it reads as a move annotation.
    prompt: `${status}\n\n${chess.pgn().split("\n\n").pop()!.replace(/ \*$/, "")}`,
    finished: !!match.result,
  };
}

/**
 * Ask a brand-new agent about the game, giving up if the game changes before
 * it answers. A fresh agent per question means no conversation history can
 * build up, and a cancelled request can never block the next one with its
 * invocation lock.
 */
async function askUnlessChanged(
  game: Game,
  nextChange: Promise<void>,
): Promise<string | null> {
  log(`Asking about the game after ${game.moveCount} moves…`);
  const started = Date.now();
  const abort = new AbortController();
  const answer = chessAgent(SYSTEM_PROMPT).invoke(game.prompt, {
    cancelSignal: abort.signal,
  });
  const result = await unlessChanged(answer, nextChange);
  const elapsed = duration(Date.now() - started);

  if (!result) {
    // Losing the race doesn't stop the request, so cancel it ourselves and
    // wait for it to wind down before moving on.
    abort.abort();
    await answer.catch(() => undefined);
    log(`Game changed after ${elapsed}; dropping that question.`);
    return null;
  }

  const text = String(result).trim();
  log(`Answer after ${elapsed} (${result.stopReason}):\n\n${text}\n`);
  return text;
}

const isPass = (text: string) => /^\W*pass\W*$/i.test(text);

/** Record the answer as a comment, so clients can subscribe to it. */
async function postTrivia(
  conn: DbConnection,
  matchId: bigint,
  moveId: bigint,
  text: string,
) {
  const post = conn.reducers.postTrivia({ matchId, moveId, text });
  if (await postComment(conn, post)) log(`Posted against move ${moveId}.`);
}

runAgent(main);
