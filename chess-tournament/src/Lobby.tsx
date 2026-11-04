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

  const vs = (m: Match) => (
    <>
      <span className="swatch white" />
      {displayName(users, m.white)}
      <span className="muted"> vs </span>
      <span className="swatch black" />
      {displayName(users, m.black)}
    </>
  );

  return (
    <div className="lobby">
      <section>
        <header className="section-head">
          <h2>Open seeks</h2>
          <button
            disabled={!isActive}
            onClick={() => createMatch().catch((e: Error) => alert(e.message))}
          >
            New match
          </button>
        </header>
        {waiting.length === 0 ? (
          <p className="muted">
            Nobody is waiting. Create a match and someone can join it.
          </p>
        ) : (
          <ul className="list">
            {waiting.map((m) => (
              <li key={String(m.id)}>
                <span>
                  #{String(m.id)} · {displayName(users, m.createdBy)}
                </span>
                {sameIdentity(m.createdBy, identity) ? (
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
            ))}
          </ul>
        )}
      </section>

      {mine.length > 0 && (
        <section>
          <h2>Your games</h2>
          <ul className="list">
            {mine.map((m) => (
              <li key={String(m.id)}>
                <span>{vs(m)}</span>
                <button onClick={() => open(m.id)}>Play</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2>Live games</h2>
        {others.length === 0 ? (
          <p className="muted">No other games in progress.</p>
        ) : (
          <ul className="list">
            {others.map((m) => (
              <li key={String(m.id)}>
                <span>{vs(m)}</span>
                <button className="secondary" onClick={() => open(m.id)}>
                  Watch
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {finished.length > 0 && (
        <section>
          <h2>Finished</h2>
          <ul className="list">
            {finished.map((m) => (
              <li key={String(m.id)}>
                <span>
                  {vs(m)} <strong className="score">{shortResult(m)}</strong>
                </span>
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
