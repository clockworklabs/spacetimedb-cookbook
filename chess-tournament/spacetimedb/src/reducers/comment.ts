import { SenderError, t } from "spacetimedb/server";
import spacetimedb from "../schema";
import { findMatch } from "../lib/match";

/** Post a line of commentary, if the sender is an authorised agent. */
export const postCommentary = spacetimedb.reducer(
  { matchId: t.u64(), moveId: t.u64(), text: t.string() },
  (ctx, { matchId, moveId, text }) => {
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
      persona: { tag: "commentator" },
      text: text.trim(),
      postedAt: ctx.timestamp,
    });
  },
);
