import { SenderError, t } from "spacetimedb/server";
import spacetimedb from "../schema";
import { findMatch } from "../lib/match";

/**
 * Post a line of commentary, and optionally its spoken audio as MP3, if the
 * sender is an authorised agent.
 */
export const postCommentary = spacetimedb.reducer(
  {
    matchId: t.u64(),
    moveId: t.u64(),
    text: t.string(),
    audio: t.option(t.array(t.u8())),
  },
  (ctx, { matchId, moveId, text, audio }) => {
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
    const comment = ctx.db.comment.insert({
      id: 0n,
      matchId,
      moveId,
      persona: { tag: "commentator" },
      text: text.trim(),
      postedAt: ctx.timestamp,
    });
    if (audio && audio.length > 0) {
      ctx.db.commentaryAudio.insert({
        commentId: comment.id,
        matchId,
        mp3: audio,
      });
    }
  },
);
