import { SenderError, t } from "spacetimedb/server";
import spacetimedb, { type Ctx } from "../schema";
import { findMatch } from "../lib/match";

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
