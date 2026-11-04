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
pnpm trivia <match_id>   # comment on a match as it's played
```

`trivia` asks a fresh (history-free) agent about each new position. If the game
changes before the agent answers, the request is cancelled and it asks again
about the latest position. It reads the same `VITE_SPACETIMEDB_*` variables as
the client; set `OLLAMA_URL` to use a non-default Ollama.

Answers other than "pass" are posted to the public `comment` table (pinned to
the move they're about), and appear in the match view's Commentary panel.
Agents keep their identity in `agents/.tokens/` (gitignored) and must be
authorised once per database by its owner. The agent prints the exact command
the first time a post is refused:

```bash
spacetime sql <db> "INSERT INTO agent (identity) VALUES (0x<agent identity>)"
```
