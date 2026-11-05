import { Chess } from "chess.js";
import {
  schema,
  table,
  t,
  SenderError,
  type Infer,
  type InferSchema,
  type ReducerCtx,
} from "spacetimedb/server";

// A player, identified by their SpacetimeDB identity. The row is created the
// first time they set a name; until then clients show a shortened identity.
const user = table(
  { name: "user", public: true },
  {
    identity: t.identity().primaryKey(),
    name: t.string(),
  },
);

const Outcome = t.enum("Outcome", ["whiteWins", "blackWins", "draw"]);

const EndReason = t.enum("EndReason", [
  "checkmate",
  "resignation",
  "stalemate",
  "insufficientMaterial",
  "threefoldRepetition",
  "fiftyMoveRule",
]);

const GameResult = t.object("GameResult", {
  outcome: Outcome,
  reason: EndReason,
  endedAt: t.timestamp(),
});

// One game of chess. Its lifecycle is carried by which optional fields are set:
//
//   waiting   white/black are none       (created, looking for an opponent)
//   playing   white/black set, no result
//   finished  result is set              (denormalised from the move list)
const match = table(
  { name: "match", public: true },
  {
    id: t.u64().primaryKey().autoInc(),
    createdBy: t.identity(),
    createdAt: t.timestamp(),
    white: t.option(t.identity()),
    black: t.option(t.identity()),
    result: t.option(GameResult),
  },
);

// The ordered list of moves in a match. `moveIndex` is the explicit sequence number
// (0 = white's first move); the auto-inc id is only a row key.
const move = table(
  {
    name: "move",
    public: true,
    indexes: [
      {
        accessor: "byMatchMoveIndex",
        algorithm: "btree",
        columns: ["matchId", "moveIndex"],
      },
    ],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64(),
    moveIndex: t.u32(),
    algebraicNotation: t.string(),
    playedAt: t.timestamp(),
  },
);

// Who a comment is from: a human (by identity) or one of the agents.
const Persona = t.enum("Persona", {
  player: t.identity(),
  trivia: t.unit(),
  commentator: t.unit(),
});

// Commentary on a match, pinned to the move it was written about. Order by
// `postedAt`; the auto-inc id is only a row key.
const comment = table(
  { name: "comment", public: true },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    moveId: t.u64(),
    persona: Persona,
    text: t.string(),
    postedAt: t.timestamp(),
  },
);

// Identities allowed to post as an agent persona. Private, and maintained by
// the database owner directly:
//
//   spacetime sql <db> "INSERT INTO agent (identity) VALUES (0x...)"
const agent = table(
  { name: "agent" },
  {
    identity: t.identity().primaryKey(),
  },
);

const spacetimedb = schema({ user, match, move, comment, agent });
export default spacetimedb;

type Ctx = ReducerCtx<InferSchema<typeof spacetimedb>>;
type MatchRow = NonNullable<ReturnType<Ctx["db"]["match"]["id"]["find"]>>;

function findMatch(ctx: Ctx, matchId: bigint): MatchRow {
  const row = ctx.db.match.id.find(matchId);
  if (!row) throw new SenderError(`No such match: ${matchId}`);
  return row;
}

// Rebuild the game by replaying every move. We replay rather than storing a
// FEN because chess.js needs the history to detect threefold repetition.
function replay(ctx: Ctx, matchId: bigint): Chess {
  const chess = new Chess();
  const moves = [...ctx.db.move.byMatchMoveIndex.filter(matchId)].sort(
    (a, b) => a.moveIndex - b.moveIndex,
  );
  for (const m of moves) chess.move(m.algebraicNotation);
  return chess;
}

type Identity = MatchRow["createdBy"];

function requireActive(row: MatchRow): { white: Identity; black: Identity } {
  if (row.result) throw new SenderError("This match has already finished");
  if (!row.white || !row.black) {
    throw new SenderError("This match is still waiting for an opponent");
  }
  return { white: row.white, black: row.black };
}

function finish(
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

export const setName = spacetimedb.reducer(
  { name: t.string() },
  (ctx, { name }) => {
    const trimmed = name.trim();
    if (trimmed.length === 0 || trimmed.length > 32) {
      throw new SenderError("Name must be between 1 and 32 characters");
    }
    const existing = ctx.db.user.identity.find(ctx.sender);
    if (existing) {
      ctx.db.user.identity.update({ ...existing, name: trimmed });
    } else {
      ctx.db.user.insert({ identity: ctx.sender, name: trimmed });
    }
  },
);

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

/** Post a comment as one of the agent personas, if the sender is an agent. */
function postAsAgent(
  ctx: Ctx,
  persona: "trivia" | "commentator",
  matchId: bigint,
  moveId: bigint,
  text: string,
) {
  if (!ctx.db.agent.identity.find(ctx.sender)) {
    throw new SenderError(
      `${ctx.sender.toHexString()} is not an authorised agent`,
    );
  }
  findMatch(ctx, matchId);
  const commentedMove = ctx.db.move.id.find(moveId);
  if (!commentedMove || commentedMove.matchId !== matchId) {
    throw new SenderError(`Move ${moveId} is not part of match ${matchId}`);
  }
  if (text.trim().length === 0) {
    throw new SenderError("Comment is empty");
  }
  ctx.db.comment.insert({
    id: 0n,
    matchId,
    moveId,
    persona: { tag: persona },
    text: text.trim(),
    postedAt: ctx.timestamp,
  });
}

export const postTrivia = spacetimedb.reducer(
  { matchId: t.u64(), moveId: t.u64(), text: t.string() },
  (ctx, { matchId, moveId, text }) =>
    postAsAgent(ctx, "trivia", matchId, moveId, text),
);

export const postCommentary = spacetimedb.reducer(
  { matchId: t.u64(), moveId: t.u64(), text: t.string() },
  (ctx, { matchId, moveId, text }) =>
    postAsAgent(ctx, "commentator", matchId, moveId, text),
);
