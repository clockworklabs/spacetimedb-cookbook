import { Chess } from "chess.js";
import { SenderError, type Infer } from "spacetimedb/server";
import {
  EndReason,
  Outcome,
  type Ctx,
  type Identity,
  type MatchRow,
} from "../schema";

export function findMatch(ctx: Ctx, matchId: bigint): MatchRow {
  const row = ctx.db.match.id.find(matchId);
  if (!row) throw new SenderError(`No such match: ${matchId}`);
  return row;
}

// Rebuild the game by replaying every move. We replay rather than storing a
// FEN because chess.js needs the history to detect threefold repetition.
export function replay(ctx: Ctx, matchId: bigint): Chess {
  const chess = new Chess();
  const moves = [...ctx.db.move.byMatchMoveIndex.filter(matchId)].sort(
    (a, b) => a.moveIndex - b.moveIndex,
  );
  for (const m of moves) chess.move(m.algebraicNotation);
  return chess;
}

export function requireActive(row: MatchRow): {
  white: Identity;
  black: Identity;
} {
  if (row.result) throw new SenderError("This match has already finished");
  if (!row.white || !row.black) {
    throw new SenderError("This match is still waiting for an opponent");
  }
  return { white: row.white, black: row.black };
}

export function finish(
  ctx: Ctx,
  row: MatchRow,
  outcome: Infer<typeof Outcome>["tag"],
  reason: Infer<typeof EndReason>["tag"],
) {
  ctx.db.match.id.update({
    ...row,
    result: {
      outcome: { tag: outcome },
      reason: { tag: reason },
      endedAt: ctx.timestamp,
    },
  });
}
