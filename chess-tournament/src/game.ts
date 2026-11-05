import { Chess } from "chess.js";
import type { Identity } from "spacetimedb";
import type { Match, Move, User } from "./module_bindings/types";

export type Status = "waiting" | "playing" | "finished";

export function matchStatus(m: Match): Status {
  if (m.result) return "finished";
  if (m.white && m.black) return "playing";
  return "waiting";
}

export function sameIdentity(a: Identity | undefined, b: Identity | undefined) {
  return !!a && !!b && a.isEqual(b);
}

export function isPlayer(m: Match, me: Identity | undefined) {
  return sameIdentity(m.white, me) || sameIdentity(m.black, me);
}

/** Rebuild the position by replaying the stored moves in move order. */
export function replay(moves: readonly Move[]): Chess {
  const chess = new Chess();
  for (const m of [...moves].sort((a, b) => a.moveIndex - b.moveIndex))
    chess.move(m.algebraicNotation);
  return chess;
}

/** "1. f3" for white's moves, "2... Qh4#" for black's. */
export function moveLabel(move: Move) {
  const number = Math.floor(move.moveIndex / 2) + 1;
  const dots = move.moveIndex % 2 === 0 ? "." : "...";
  return `${number}${dots} ${move.algebraicNotation}`;
}

export function displayName(users: readonly User[], id: Identity | undefined) {
  if (!id) return "—";
  const user = users.find((u) => u.identity.isEqual(id));
  return user?.name ?? `anon-${id.toHexString().slice(-6)}`;
}

const REASONS: Record<string, string> = {
  Checkmate: "checkmate",
  Resignation: "resignation",
  Stalemate: "stalemate",
  InsufficientMaterial: "insufficient material",
  ThreefoldRepetition: "threefold repetition",
  FiftyMoveRule: "the fifty-move rule",
};

export function describeResult(m: Match, users: readonly User[]): string {
  const r = m.result;
  if (!r) return "";
  const reason = REASONS[r.reason.tag] ?? r.reason.tag;
  switch (r.outcome.tag) {
    case "WhiteWins":
      return `${displayName(users, m.white)} (white) wins by ${reason}`;
    case "BlackWins":
      return `${displayName(users, m.black)} (black) wins by ${reason}`;
    case "Draw":
      return `Draw by ${reason}`;
  }
}

export function shortResult(m: Match): string {
  switch (m.result?.outcome.tag) {
    case "WhiteWins":
      return "1–0";
    case "BlackWins":
      return "0–1";
    case "Draw":
      return "½–½";
    default:
      return "";
  }
}
