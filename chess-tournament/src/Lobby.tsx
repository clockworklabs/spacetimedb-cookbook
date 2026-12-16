import type { ReactNode } from "react";
import { useReducer, useSpacetimeDB, useTable } from "spacetimedb/react";
import { reducers, tables } from "./module_bindings";
import type { Match } from "./module_bindings/types";
import {
  displayName,
  isPlayer,
  matchStatus,
  sameIdentity,
  shortResult,
} from "./game";

const newestFirst = (a: Match, b: Match) =>
  Number(b.createdAt.microsSinceUnixEpoch - a.createdAt.microsSinceUnixEpoch);

export function Lobby({ open }: { open: (id: bigint) => void }) {
  const { identity, isActive } = useSpacetimeDB();
  const [matches] = useTable(tables.match);
  const [users] = useTable(tables.user);
  const createMatch = useReducer(reducers.createMatch);
  const joinMatch = useReducer(reducers.joinMatch);
  const cancelMatch = useReducer(reducers.cancelMatch);

  const sorted = [...matches].sort(newestFirst);
  const waiting = sorted.filter((m) => matchStatus(m) === "waiting");
  const playing = sorted.filter((m) => matchStatus(m) === "playing");
  const mine = playing.filter((m) => isPlayer(m, identity));
  const others = playing.filter((m) => !isPlayer(m, identity));
  const finished = sorted.filter((m) => matchStatus(m) === "finished");

  const join = (id: bigint) =>
    joinMatch({ matchId: id }).then(
      () => open(id),
      (e: Error) => alert(e.message),
    );

  // White's name, then the score (or what's happening), then Black's.
  const fixture = (m: Match, middle: ReactNode) => (
    <div className="fixture">
      <span className="side white">
        <span>{displayName(users, m.white)}</span>
        <span className="chip white" aria-label="White" />
      </span>
      <span className="middle">{middle}</span>
      <span className="side black">
        <span className="chip black" aria-label="Black" />
        <span>{displayName(users, m.black)}</span>
      </span>
    </div>
  );
  const versus = <span className="versus">v</span>;

  return (
    <div className="lobby">
      <section>
        <header className="section-head">
          <h2>Waiting for an opponent</h2>
          <button
            disabled={!isActive}
            onClick={() => createMatch().catch((e: Error) => alert(e.message))}
          >
            New match
          </button>
        </header>
        <ul className="list">
          {waiting.length === 0 && (
            <li className="empty">
              Nobody is waiting. Start a new match and someone can join it.
            </li>
          )}
          {waiting.map((m) => {
            const mineToCancel = sameIdentity(m.createdBy, identity);
            return (
              <li key={String(m.id)}>
                <span className="seek">
                  <span className="seek-number">Match {String(m.id)}</span>
                  <span>
                    {mineToCancel
                      ? "Your match. Waiting for someone to join."
                      : `${displayName(users, m.createdBy)} wants a game.`}
                  </span>
                </span>
                {mineToCancel ? (
                  <button
                    className="secondary"
                    onClick={() => cancelMatch({ matchId: m.id })}
                  >
                    Cancel
                  </button>
                ) : (
                  <button disabled={!isActive} onClick={() => join(m.id)}>
                    Join
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {mine.length > 0 && (
        <section>
          <h2>Your games</h2>
          <ul className="list">
            {mine.map((m) => (
              <li key={String(m.id)}>
                {fixture(m, versus)}
                <button onClick={() => open(m.id)}>Play</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2>Live now</h2>
        <ul className="list">
          {others.length === 0 && (
            <li className="empty">No other games are being played.</li>
          )}
          {others.map((m) => (
            <li key={String(m.id)}>
              {fixture(
                m,
                <span className="live">
                  <span className="tally" />
                  Live
                </span>,
              )}
              <button className="secondary" onClick={() => open(m.id)}>
                Watch
              </button>
            </li>
          ))}
        </ul>
      </section>

      {finished.length > 0 && (
        <section>
          <h2>Results</h2>
          <ul className="list">
            {finished.map((m) => (
              <li key={String(m.id)}>
                {fixture(m, <span className="score">{shortResult(m)}</span>)}
                <button className="secondary" onClick={() => open(m.id)}>
                  Review
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
