import { SenderError, t } from "spacetimedb/server";
import spacetimedb from "../schema";
import { findMatch, finish, replay, requireActive } from "../lib/match";
import { deleteVoiceRoom } from "../lib/voice";

export const createMatch = spacetimedb.reducer((ctx) => {
  ctx.db.match.insert({
    id: 0n,
    createdBy: ctx.sender,
    createdAt: ctx.timestamp,
    white: undefined,
    black: undefined,
    result: undefined,
  });
});

export const cancelMatch = spacetimedb.reducer(
  { matchId: t.u64() },
  (ctx, { matchId }) => {
    const row = findMatch(ctx, matchId);
    if (!row.createdBy.equals(ctx.sender)) {
      throw new SenderError("Only the creator can cancel a match");
    }
    if (row.white || row.black) {
      throw new SenderError("Cannot cancel a match that has started");
    }
    deleteVoiceRoom(ctx, matchId);
    ctx.db.match.id.delete(matchId);
  },
);

export const joinMatch = spacetimedb.reducer(
  { matchId: t.u64() },
  (ctx, { matchId }) => {
    const row = findMatch(ctx, matchId);
    if (row.white || row.black) {
      throw new SenderError("This match already has two players");
    }
    if (row.createdBy.equals(ctx.sender)) {
      throw new SenderError("You cannot join your own match");
    }
    const creatorIsWhite = ctx.random() < 0.5;
    ctx.db.match.id.update({
      ...row,
      white: creatorIsWhite ? row.createdBy : ctx.sender,
      black: creatorIsWhite ? ctx.sender : row.createdBy,
    });
  },
);

// `from`/`to` are squares like "e2"; `promotion` is one of "q", "r", "b", "n".
export const makeMove = spacetimedb.reducer(
  {
    matchId: t.u64(),
    from: t.string(),
    to: t.string(),
    promotion: t.option(t.string()),
  },
  (ctx, { matchId, from, to, promotion }) => {
    const row = findMatch(ctx, matchId);
    const { white, black } = requireActive(row);

    const chess = replay(ctx, matchId);
    const toMove = chess.turn() === "w" ? white : black;
    if (!toMove.equals(ctx.sender)) {
      throw new SenderError("It's not your turn");
    }

    let played;
    try {
      played = chess.move({ from, to, promotion });
    } catch {
      throw new SenderError(`Illegal move: ${from}-${to}`);
    }

    ctx.db.move.insert({
      id: 0n,
      matchId,
      moveIndex: chess.history().length - 1,
      algebraicNotation: played.san,
      playedAt: ctx.timestamp,
    });

    if (chess.isCheckmate()) {
      // The side that just moved delivered mate.
      finish(
        ctx,
        row,
        played.color === "w" ? "whiteWins" : "blackWins",
        "checkmate",
      );
    } else if (chess.isStalemate()) {
      finish(ctx, row, "draw", "stalemate");
    } else if (chess.isInsufficientMaterial()) {
      finish(ctx, row, "draw", "insufficientMaterial");
    } else if (chess.isThreefoldRepetition()) {
      finish(ctx, row, "draw", "threefoldRepetition");
    } else if (chess.isDrawByFiftyMoves()) {
      finish(ctx, row, "draw", "fiftyMoveRule");
    }
  },
);

export const resign = spacetimedb.reducer(
  { matchId: t.u64() },
  (ctx, { matchId }) => {
    const row = findMatch(ctx, matchId);
    const { white, black } = requireActive(row);
    if (white.equals(ctx.sender)) {
      finish(ctx, row, "blackWins", "resignation");
    } else if (black.equals(ctx.sender)) {
      finish(ctx, row, "whiteWins", "resignation");
    } else {
      throw new SenderError("You are not playing in this match");
    }
  },
);
