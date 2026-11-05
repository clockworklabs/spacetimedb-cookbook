# Chess Tournament

Asynchronous chess on SpacetimeDB. Part 1: players, matches and moves.

## Data model

| Table   | Purpose                                                              |
|---------|----------------------------------------------------------------------|
| `user`  | Display name per SpacetimeDB identity (optional; anon names otherwise) |
| `match` | One game. `white`/`black` are set on join; `result` is set on finish  |
| `move`  | Ordered moves per match (`match_id`, `move_index`, `algebraic_notation`)                    |

A match's state is implied by its optional fields:

- **waiting** — `white`/`black` unset
- **playing** — both set, no `result`
- **finished** — `result` set (denormalised from the move list)

## Reducers

- `set_name(name)`
- `create_match()` / `cancel_match(match_id)` (creator only, before anyone joins)
- `join_match(match_id)` — colours are assigned with `ctx.random()`
- `make_move(match_id, from, to, promotion?)` — validated with
  [chess.js](https://github.com/jhlywa/chess.js) by replaying the stored moves;
  checkmate, stalemate and the automatic draws finish the match
- `resign(match_id)`

## Running locally

```bash
spacetime start
pnpm spacetime:publish:local
pnpm spacetime:generate
VITE_SPACETIMEDB_HOST=ws://127.0.0.1:3000 VITE_SPACETIMEDB_DB_NAME=chess-tournament pnpm dev
```

Without the env overrides, `.env.local` points the client at Maincloud.

## Agents

Node processes in `agents/` that watch the database and talk to a local
[Ollama](https://ollama.com) model through [Strands](https://strandsagents.com/).

```bash
pnpm trivia <match_id>        # the researcher: facts about the game so far
pnpm commentator <match_id>   # the voice on air: tells the crowd the story
```

They're two personalities with opposite relationships to time:

- **`trivia`** (the researcher) has no memory. It asks a fresh agent about each
  new position, and if the game changes before the answer arrives, it cancels
  the request and asks about the latest position instead.
- **`commentator`** remembers the whole broadcast (one agent, with a sliding
  window of history) and never stops mid-sentence. News that arrives while it
  speaks waits for its next line: new moves, the researcher's notes, the
  result. If nothing happens for 20 seconds, the dead-air clock makes it say
  something anyway.

Both read the same `VITE_SPACETIMEDB_*` variables as the client; set
`OLLAMA_URL` to use a non-default Ollama. Ollama answers one request at a time
by default, so the two agents queue behind each other.

Both post to the public `comment` table (pinned to the move they're about),
which the match view shows as its Commentary panel. The researcher's "pass"
answers aren't posted.
Agents keep their identity in `agents/.tokens/` (gitignored) and must be
authorised once per database by its owner. The agent prints the exact command
the first time a post is refused:

```bash
spacetime sql <db> "INSERT INTO agent (identity) VALUES (0x<agent identity>)"
```
