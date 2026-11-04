// Watches one match and asks a forgetful chess-historian agent for a piece of
// trivia about the game so far, each time the game changes.
//
//   pnpm trivia <match_id>
//
// The process is always waiting on one of two things: the next change to the
// game, or the agent's answer about the current position. Whichever arrives
// first wins. If the game moves on before the agent answers, the answer would
// be about a stale position, so we cancel the request and start again.

import { Agent } from "@strands-agents/sdk";
import { tables, type DbConnection } from "../src/module_bindings";
import { replay, shortResult } from "../src/game";
import { changeSignal } from "./shared/change-signal";
import { ollamaModel } from "./shared/model";
import { connect, target } from "./shared/spacetime";

// Everything that defines this task's agent: which model, and how it's briefed.
const MODEL_ID = "qwen3.5:9b-q4_K_M";
const SYSTEM_PROMPT =
  "You are a chess expert who has a great grasp of the history of the game and its trivia. If you're given a game, you either come up with an interesting fact about it, in one paragraph, or simply say 'Pass'.";

const log = (message: string) =>
  console.log(`${new Date().toISOString().slice(11, 19)} ${message}`);

function parseMatchId(arg: string | undefined): bigint {
  if (!arg || !/^\d+$/.test(arg)) {
    console.error("Usage: pnpm trivia <match_id>");
    process.exit(2);
  }
  return BigInt(arg);
}

type Game = {
  moveCount: number;
  /** The latest move: the one a comment on this position is pinned to. */
  lastMoveId: bigint | null;
  prompt: string;
  finished: boolean;
};

/** Read the current state of the match from the client cache. */
function currentGame(conn: DbConnection, matchId: bigint): Game | null {
  const match = conn.db.match.id.find(matchId);
  if (!match) return null;
  const moves = [...conn.db.move.iter()]
    .filter((m) => m.matchId === matchId)
    .sort((a, b) => a.moveIndex - b.moveIndex);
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
    lastMoveId: moves.length > 0 ? moves[moves.length - 1].id : null,
    // Just the movetext. chess.js always emits the standard PGN headers filled
    // with "?" placeholders, which the model reads as missing information, and
    // the in-progress result marker "*", which it reads as a move annotation.
    prompt: `${status}\n\n${chess.pgn().split("\n\n").pop()!.replace(/ \*$/, "")}`,
    finished: !!match.result,
  };
}

/**
 * Ask a brand-new agent about the game. A fresh agent per question means no
 * conversation history can build up, and a cancelled request can never block
 * the next one with its invocation lock.
 */
async function askForTrivia(prompt: string, cancelSignal: AbortSignal) {
  const agent = new Agent({
    model: ollamaModel({ modelId: MODEL_ID }),
    systemPrompt: SYSTEM_PROMPT,
    printer: false,
  });
  const result = await agent.invoke(prompt, { cancelSignal });
  return { stopReason: result.stopReason, text: String(result).trim() };
}

const isPass = (text: string) => /^\W*pass\W*$/i.test(text);

/** Record the answer as a comment, so clients can subscribe to it. */
async function publish(
  conn: DbConnection,
  matchId: bigint,
  moveId: bigint,
  text: string,
) {
  if (isPass(text)) {
    log("Agent passed; nothing to post.");
    return;
  }
  try {
    await conn.reducers.postTrivia({ matchId, moveId, text });
    log(`Posted against move ${moveId}.`);
  } catch (err) {
    log(`Could not post comment: ${(err as Error).message}`);
    if ((err as Error).message.includes("not an authorised agent")) {
      log(
        `Authorise this agent with:\n  spacetime sql ${process.env.VITE_SPACETIMEDB_DB_NAME ?? "chess-tournament"} ` +
          `"INSERT INTO agent (identity) VALUES (0x${conn.identity!.toHexString()})"`,
      );
    }
  }
}

async function main() {
  const matchId = parseMatchId(process.argv[2]);
  const conn = await connect("trivia");
  log(
    `Connected to ${target} as ${conn.identity!.toHexString()}; watching match #${matchId}`,
  );

  const changed = changeSignal();
  conn.db.match.onInsert(changed.notify);
  conn.db.match.onUpdate(changed.notify);
  conn.db.match.onDelete(changed.notify);
  conn.db.move.onInsert(changed.notify);

  await new Promise<void>((resolve, reject) => {
    conn
      .subscriptionBuilder()
      .onApplied(() => resolve())
      .onError((ctx) => reject(ctx.event ?? new Error("Subscription failed")))
      .subscribe([
        tables.match.where((r) => r.id.eq(matchId)),
        tables.move.where((r) => r.matchId.eq(matchId)),
      ]);
  });

  let lastPrompt: string | null = null;
  let inFlight: AbortController | null = null;
  process.on("SIGINT", () => {
    inFlight?.abort();
    conn.disconnect();
    process.exit(130);
  });

  while (true) {
    // Take the next-change promise before reading state, so nothing that
    // arrives while we work can slip past unnoticed.
    const nextChange = changed.next();
    const game = currentGame(conn, matchId);

    if (!game) {
      log(`Match #${matchId} does not exist (or was cancelled).`);
      break;
    }

    if (game.moveCount > 0 && game.prompt !== lastPrompt) {
      log(`Asking about the game after ${game.moveCount} moves…`);
      const started = Date.now();
      const abort = new AbortController();
      inFlight = abort;

      const answer = askForTrivia(game.prompt, abort.signal).then((a) => ({
        kind: "answer" as const,
        ...a,
      }));
      const winner = await Promise.race([
        answer,
        nextChange.then(() => ({ kind: "changed" as const })),
      ]);
      const seconds = ((Date.now() - started) / 1000).toFixed(1);

      if (winner.kind === "answer") {
        lastPrompt = game.prompt;
        log(
          `Answer after ${seconds}s (${winner.stopReason}):\n\n${winner.text}\n`,
        );
        await publish(conn, matchId, game.lastMoveId!, winner.text);
      } else {
        // Promise.race doesn't stop the loser, so cancel it ourselves and
        // wait for it to wind down before moving on.
        abort.abort();
        await answer.catch(() => undefined);
        log(`Game changed after ${seconds}s; dropping that question.`);
        inFlight = null;
        continue;
      }
      inFlight = null;
    }

    if (game.finished && (game.moveCount === 0 || game.prompt === lastPrompt)) {
      log("Game over and commented on. Done.");
      break;
    }

    await nextChange;
  }

  conn.disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
