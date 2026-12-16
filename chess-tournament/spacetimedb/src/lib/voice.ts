import * as voip from "@pogly/spacetimedb-voip";
import type { Ctx } from "../schema";

const roomName = (matchId: bigint) => `match-${matchId}`;

/** The match's voice room, if anyone has joined it yet. */
function findRoom(ctx: Ctx, matchId: bigint) {
  return ctx.as.voip.db.room.name.find(roomName(matchId));
}

/** The match's voice room, created (locked) on first use. */
export function voiceRoomFor(ctx: Ctx, matchId: bigint): bigint {
  return (
    findRoom(ctx, matchId)?.id ??
    voip.newRoom(ctx.as.voip, roomName(matchId), { locked: true })
  );
}

/** A cancelled match's room goes with it. */
export function deleteVoiceRoom(ctx: Ctx, matchId: bigint) {
  const room = findRoom(ctx, matchId);
  if (room) voip.deleteRoom(ctx.as.voip, room.id);
}
