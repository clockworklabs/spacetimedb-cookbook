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
