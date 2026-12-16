// Voice chat for a match, through the voip submodule (`@pogly/spacetimedb-voip`).
//
// Each match has one locked voice room, created the first time anyone joins.
// The two players and the commentator agent can speak; everyone else who joins
// is a listener. Audio itself never touches our tables: clients send Opus
// frames with `voip.send`, and the submodule broadcasts them on its
// `voip.packet` event table, which the filter below delivers only to the
// people in the same room.

import { t } from "spacetimedb/server";
import * as voip from "@pogly/spacetimedb-voip";
import spacetimedb, { type Ctx } from "../schema";
import { findMatch } from "../lib/match";
import { voiceRoomFor } from "../lib/voice";

/** Rooms are made only here, never by clients. */
const VOIP_SETTINGS: voip.Settings = {
  ...voip.DEFAULT_SETTINGS,
  clientsCreateRooms: false,
};

/**
 * `init` only runs on a database's first publish, so an existing database gets
 * its settings on the next connection instead. Writes only if they differ.
 */
function ensureConfigured(ctx: Ctx) {
  const v = ctx.as.voip;
  if (
    voip.settings(v).clientsCreateRooms !== VOIP_SETTINGS.clientsCreateRooms
  ) {
    voip.configure(v, VOIP_SETTINGS);
  }
}

/** Voice packets only reach the people in the same room. */
export const voipPacketFilter = spacetimedb.clientVisibilityFilter.sql(
  voip.packetFilterSql("voip"),
);

export const init = spacetimedb.init((ctx) => ensureConfigured(ctx));

export const onConnect = spacetimedb.clientConnected((ctx) => {
  ensureConfigured(ctx);
  voip.onConnect(ctx.as.voip);
});

export const onDisconnect = spacetimedb.clientDisconnected((ctx) => {
  voip.onDisconnect(ctx.as.voip);
});

/**
 * Join a match's voice room: players and the commentator to talk, anyone else
 * to listen. Leaving is the submodule's own `voip.leave`.
 */
export const joinVoice = spacetimedb.reducer(
  { matchId: t.u64() },
  (ctx, { matchId }) => {
    const match = findMatch(ctx, matchId);
    const v = ctx.as.voip;
    voip.joinRoom(v, ctx.sender, voiceRoomFor(ctx, matchId));

    const isPlayer = [match.createdBy, match.white, match.black].some((who) =>
      who?.equals(ctx.sender),
    );
    const isAgent = !!ctx.db.agent.identity.find(ctx.sender);
    voip.setServerMuted(v, ctx.sender, !(isPlayer || isAgent));
  },
);
