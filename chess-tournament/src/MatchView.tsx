import { useMemo, useState } from "react";
import { useReducer, useSpacetimeDB, useTable } from "spacetimedb/react";
import { reducers, tables } from "./module_bindings";
import { Board } from "./Board";
import { Commentary } from "./Commentary";
import { VoicePanel } from "./VoicePanel";
import {
  describeResult,
  displayName,
  matchStatus,
  replay,
  sameIdentity,
} from "./game";

export function MatchView({ matchId }: { matchId: bigint }) {
  const { identity } = useSpacetimeDB();
  const [matches, matchesReady] = useTable(
    tables.match.where((r) => r.id.eq(matchId)),
  );
  const [moves] = useTable(tables.move.where((r) => r.matchId.eq(matchId)));
  const [users] = useTable(tables.user);
  const makeMove = useReducer(reducers.makeMove);
  const resign = useReducer(reducers.resign);
  const [error, setError] = useState<string | null>(null);

  const match = matches[0];
  const chess = useMemo(() => replay(moves), [moves]);

  if (!match) {
    return (
      <p className="muted">{matchesReady ? "No such match." : "Loading…"}</p>
    );
  }

  const status = matchStatus(match);
  const myColour = sameIdentity(match.white, identity)
    ? "w"
    : sameIdentity(match.black, identity)
      ? "b"
      : null;
  const myTurn = status === "playing" && myColour === chess.turn();
  const history = chess.history({ verbose: true });
  const last = history[history.length - 1];

  const play = (from: string, to: string, promotion?: string) => {
    setError(null);
    makeMove({ matchId, from, to, promotion }).catch((e: Error) =>
      setError(e.message),
    );
  };

  const doResign = () => {
    if (!confirm("Resign this game?")) return;
    resign({ matchId }).catch((e: Error) => setError(e.message));
  };

  // Pair half-moves into numbered rows: 1. e4 e5  2. Nf3 ...
  const notations = chess.history();
  const rows = [];
  for (let i = 0; i < notations.length; i += 2) {
    rows.push({
      moveNumber: i / 2 + 1,
      white: notations[i],
      black: notations[i + 1],
    });
  }

  const statusLine =
    status === "waiting"
      ? "Waiting for an opponent…"
      : status === "finished"
        ? describeResult(match, users)
        : myColour
          ? myTurn
            ? `Your move${chess.inCheck() ? " — check!" : ""}`
            : "Opponent's move"
          : `${chess.turn() === "w" ? "White" : "Black"} to move${chess.inCheck() ? " — check" : ""}`;

  const top = myColour === "b" ? "white" : "black";
  const bottom = top === "white" ? "black" : "white";
  const playerLabel = (side: "white" | "black") => (
    <div
      className={`player ${chess.turn() === side[0] && status === "playing" ? "to-move" : ""}`}
    >
      <span className={`swatch ${side}`} />
      {displayName(users, match[side])}
      {sameIdentity(match[side], identity) && (
        <span className="muted"> (you)</span>
      )}
    </div>
  );

  return (
    <div className="match">
      <div className="match-board">
        {playerLabel(top)}
        <Board
          chess={chess}
          orientation={myColour ?? "w"}
          interactive={myTurn}
          lastMove={last}
          onMove={play}
        />
        {playerLabel(bottom)}
      </div>
      <aside className="match-side">
        <h2>Match #{String(match.id)}</h2>
        <p className={`status ${status}`}>{statusLine}</p>
        {!myColour && status === "playing" && (
          <p className="muted">You are spectating.</p>
        )}
        {error && <p className="error">{error}</p>}
        <ol className="moves">
          {rows.map((r) => (
            <li key={r.moveNumber}>
              <span className="muted">{r.moveNumber}.</span>
              <span>{r.white}</span>
              <span>{r.black ?? ""}</span>
            </li>
          ))}
        </ol>
        {myColour && status === "playing" && (
          <button className="danger" onClick={doResign}>
            Resign
          </button>
        )}
        {/* Keyed so moving to another match leaves this one's voice room. */}
        <VoicePanel key={String(matchId)} match={match} users={users} />
      </aside>
      <Commentary matchId={matchId} moves={moves} users={users} />
    </div>
  );
}
