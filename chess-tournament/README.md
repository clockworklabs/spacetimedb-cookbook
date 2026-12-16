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
pnpm commentator <match_id>   # the voice on air: tells the crowd the story
```

The commentator remembers the whole broadcast (one agent, one growing
conversation) and speaks one sentence at a time. After each sentence it waits
until the sentence is nearly said, then looks at the match again: if
there are new moves or a result, it's told about them before its next
sentence; if not, it's told to carry on. Because the conversation only ever
grows at the end, Ollama reuses its prompt cache and each sentence is cheap.
After three sentences without news it falls quiet until the next move, or
until 20 seconds of dead air makes it say something anyway.

It reads the same `VITE_SPACETIMEDB_*` variables as the client; set
`OLLAMA_URL` to use a non-default Ollama.

It posts each sentence to the public `comment` table (pinned to the latest
move), which the match view shows as its Commentary panel.

### Voice

With an [ElevenLabs](https://elevenlabs.io) key, the commentator also records
each sentence as MP3 and sends it with the text, in the same reducer call. The
audio goes out on `commentary_audio`, an event table: watchers get each line
as it's said, and nothing is stored or replayed to late joiners. The match
view plays it after you click **Sound on**. The key stays with the agent,
never in the browser, and each sentence is recorded once however many people
are watching.

Set these in `.env.local`:

| Variable             | Default             |                                         |
|----------------------|---------------------|-----------------------------------------|
| `ELEVENLABS_API_KEY` |                     | Without it, commentary is text only     |
| `ELEVENLABS_VOICE`   | `Daniel`            | Voice name (prefix ok) or ID            |
| `ELEVENLABS_MODEL`   | `eleven_flash_v2_5` | The lowest-latency model                |

Knowing each clip's length, the commentator starts on its next sentence just
early enough to have it ready as the current one ends.

Agents keep their identity in `agents/.tokens/` (gitignored) and must be
authorised once per database by its owner. The agent prints the exact command
the first time a post is refused:

```bash
spacetime sql <db> "INSERT INTO agent (identity) VALUES (0x<agent identity>)"
```
