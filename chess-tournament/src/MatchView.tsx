import { useEffect, useMemo, useRef, useState } from "react";
import { useReducer, useSpacetimeDB, useTable } from "spacetimedb/react";
import { reducers, tables } from "./module_bindings";
import { Board } from "./Board";
import { Caption, Transcript } from "./Commentary";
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
  // Keep the newest move in view as the scoresheet grows.
  const scoresheet = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = scoresheet.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [moves.length]);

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
      ? "Waiting for an opponent to join."
      : status === "finished"
        ? describeResult(match, users)
        : myColour
          ? myTurn
            ? chess.inCheck()
              ? "Your move. You're in check."
              : "Your move."
            : "Waiting for your opponent to move."
          : `${chess.turn() === "w" ? "White" : "Black"} to move${chess.inCheck() ? ", in check." : "."}`;

  const top = myColour === "b" ? "white" : "black";
  const bottom = top === "white" ? "black" : "white";
  const nameplate = (side: "white" | "black", position: "top" | "bottom") => {
    const toMove = status === "playing" && chess.turn() === side[0];
    return (
      <div className={`nameplate ${position} ${toMove ? "to-move" : ""}`}>
        <span className={`chip ${side}`} aria-label={side} />
        <span className="name">{displayName(users, match[side])}</span>
        {sameIdentity(match[side], identity) && (
          <span className="you">You</span>
        )}
        {toMove && <span className="turn">To move</span>}
      </div>
    );
  };
  const latestIndex = notations.length - 1;

  const commentaryProps = { matchId, moves, users };

  return (
    <div className="match">
      <div className="match-board">
        {nameplate(top, "top")}
        <Board
          chess={chess}
          orientation={myColour ?? "w"}
          interactive={myTurn}
          lastMove={last}
          onMove={play}
        />
        {nameplate(bottom, "bottom")}
      </div>
      <div className="match-live">
        <header className="bug">
          <h2>Match {String(match.id)}</h2>
          {status === "playing" && (
            <span className="live">
              <span className="tally" />
              Live
            </span>
          )}
        </header>
        <p className={`status ${status}`}>
          {statusLine}
          {!myColour && status === "playing" && (
            <span className="muted"> You're watching.</span>
          )}
        </p>
        {error && <p className="error">{error}</p>}
        <Caption {...commentaryProps} />
      </div>
      <aside className="match-side">
        {rows.length > 0 && (
          <ol className="moves" aria-label="Moves" ref={scoresheet}>
            {rows.map((r) => (
              <li key={r.moveNumber}>
                <span className="number">{r.moveNumber}.</span>
                <span
                  className={
                    (r.moveNumber - 1) * 2 === latestIndex ? "latest" : ""
                  }
                >
                  {r.white}
                </span>
                <span
                  className={
                    (r.moveNumber - 1) * 2 + 1 === latestIndex ? "latest" : ""
                  }
                >
                  {r.black ?? ""}
                </span>
              </li>
            ))}
          </ol>
        )}
        {myColour && status === "playing" && (
          <button className="danger" onClick={doResign}>
            Resign
          </button>
        )}
        {/* Keyed so moving to another match leaves this one's voice room. */}
        <VoicePanel key={String(matchId)} match={match} users={users} />
      </aside>
      <div className="match-talk">
        <Transcript {...commentaryProps} />
      </div>
    </div>
  );
}
