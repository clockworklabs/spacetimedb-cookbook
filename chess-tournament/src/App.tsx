import { useEffect, useState } from "react";
import { useReducer, useSpacetimeDB, useTable } from "spacetimedb/react";
import { reducers, tables } from "./module_bindings";
import { displayName } from "./game";
import { Lobby } from "./Lobby";
import { MatchView } from "./MatchView";

// Minimal hash routing: "#/match/42" shows a match, anything else the lobby.
function useRoute(): [bigint | null, (id: bigint | null) => void] {
  const parse = () => {
    const m = window.location.hash.match(/^#\/match\/(\d+)$/);
    return m ? BigInt(m[1]) : null;
  };
  const [matchId, setMatchId] = useState(parse);
  useEffect(() => {
    const onHash = () => setMatchId(parse());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = (id: bigint | null) => {
    window.location.hash = id === null ? "" : `/match/${id}`;
  };
  return [matchId, go];
}

function NameEditor() {
  const { identity, isActive } = useSpacetimeDB();
  const [users] = useTable(tables.user);
  const setName = useReducer(reducers.setName);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const current = displayName(users, identity);

  if (!editing) {
    return (
      <button
        className="secondary"
        disabled={!isActive}
        onClick={() => {
          setDraft(current);
          setEditing(true);
        }}
      >
        {current} ✎
      </button>
    );
  }
  return (
    <form
      className="name-form"
      onSubmit={(e) => {
        e.preventDefault();
        setName({ name: draft }).then(
          () => setEditing(false),
          (err: Error) => alert(err.message),
        );
      }}
    >
      <input
        autoFocus
        value={draft}
        maxLength={32}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button type="submit">Save</button>
    </form>
  );
}

export default function App() {
  const { isActive } = useSpacetimeDB();
  const [matchId, go] = useRoute();

  return (
    <div className="app">
      <header className="top">
        <h1 onClick={() => go(null)}>♞ Chess</h1>
        <div className="top-right">
          <span
            className={`dot ${isActive ? "on" : "off"}`}
            title={isActive ? "Connected" : "Disconnected"}
          />
          <NameEditor />
        </div>
      </header>
      {matchId !== null && (
        <a className="back" href="#">
          ← Lobby
        </a>
      )}
      <main>
        {matchId === null ? (
          <Lobby open={go} />
        ) : (
          <MatchView matchId={matchId} />
        )}
      </main>
    </div>
  );
}
