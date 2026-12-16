import {
  schema,
  table,
  t,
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

export const Outcome = t.enum("Outcome", ["whiteWins", "blackWins", "draw"]);

export const EndReason = t.enum("EndReason", [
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

// Who a comment is from: a human (by identity) or the commentator agent.
const Persona = t.enum("Persona", {
  player: t.identity(),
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

// The commentator's voice for one line of commentary, as MP3. An event table:
// broadcast to whoever is watching at the time and never stored, so nobody
// joining later hears old lines.
const commentaryAudio = table(
  { name: "commentary_audio", public: true, event: true },
  {
    commentId: t.u64(),
    matchId: t.u64(),
    mp3: t.array(t.u8()),
  },
);

// Identities allowed to post as the commentator. Private, and maintained by
// the database owner directly:
//
//   spacetime sql <db> "INSERT INTO agent (identity) VALUES (0x...)"
const agent = table(
  { name: "agent" },
  {
    identity: t.identity().primaryKey(),
  },
);

const spacetimedb = schema({
  user,
  match,
  move,
  comment,
  commentaryAudio,
  agent,
});
export default spacetimedb;

export type Ctx = ReducerCtx<InferSchema<typeof spacetimedb>>;
export type MatchRow = NonNullable<
  ReturnType<Ctx["db"]["match"]["id"]["find"]>
>;
export type Identity = MatchRow["createdBy"];
