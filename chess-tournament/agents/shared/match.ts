import { tables, type DbConnection } from "../../src/module_bindings";
import { changeSignal, type ChangeSignal } from "./change-signal";
import { connect, target } from "./spacetime";

export const log = (message: string) =>
  console.log(`${new Date().toISOString().slice(11, 19)} ${message}`);

/** "12s" or "3m 7s". */
export function duration(ms: number) {
  const seconds = Math.round(ms / 1000);
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
}

function parseMatchId(script: string): bigint {
  const arg = process.argv[2];
  if (!arg || !/^\d+$/.test(arg)) {
    console.error(`Usage: pnpm ${script} <match_id>`);
    process.exit(2);
  }
  return BigInt(arg);
}

/**
 * Load one match into the client cache: the match row, its moves and
 * comments, and the users (for names). Resolves once the data is there.
 */
function subscribeToMatch(conn: DbConnection, matchId: bigint): Promise<void> {
  return new Promise((resolve, reject) => {
    conn
      .subscriptionBuilder()
      .onApplied(() => resolve())
      .onError((ctx) => reject(ctx.event ?? new Error("Subscription failed")))
      .subscribe([
        tables.match.where((r) => r.id.eq(matchId)),
        tables.move.where((r) => r.matchId.eq(matchId)),
        tables.comment.where((r) => r.matchId.eq(matchId)),
        tables.user,
      ]);
  });
}

type WatchedTable = "match" | "move" | "comment";

/**
 * Everything an agent needs before its loop: the match id from the command
 * line, a connection under the agent's own identity, the match loaded into the
 * cache, and a change signal wired to the tables it cares about. Ctrl-C
 * disconnects and exits.
 *
 * Choose `watch` carefully: a wake-up is a cue to re-read the match, and an
 * agent that cancels work when woken shouldn't be woken by tables it ignores.
 */
export async function openMatch(agentName: string, watch: WatchedTable[]) {
  const matchId = parseMatchId(agentName);
  const conn = await connect(agentName);
  log(
    `Connected to ${target} as ${conn.identity!.toHexString()}; match #${matchId}`,
  );

  const changed = changeSignal();
  for (const table of watch) {
    conn.db[table].onInsert(changed.notify);
    conn.db[table].onUpdate(changed.notify);
    conn.db[table].onDelete(changed.notify);
  }

  await subscribeToMatch(conn, matchId);

  process.on("SIGINT", () => {
    conn.disconnect();
    process.exit(130);
  });

  return { conn, matchId, changed };
}

/** The match's moves, in the order they were played. */
export function movesOf(conn: DbConnection, matchId: bigint) {
  return [...conn.db.move.iter()]
    .filter((m) => m.matchId === matchId)
    .sort((a, b) => a.moveIndex - b.moveIndex);
}

/**
 * Run a comment-posting reducer, logging rather than throwing on failure. A
 * refusal for want of authorisation prints the command that grants it.
 * Resolves to whether the comment was posted.
 */
export async function postComment(
  conn: DbConnection,
  post: Promise<void>,
): Promise<boolean> {
  try {
    await post;
    return true;
  } catch (err) {
    const message = (err as Error).message;
    log(`Could not post comment: ${message}`);
    if (message.includes("not an authorised agent")) {
      const db = process.env.VITE_SPACETIMEDB_DB_NAME ?? "chess-tournament";
      log(
        `Authorise this agent with:\n  spacetime sql ${db} ` +
          `"INSERT INTO agent (identity) VALUES (0x${conn.identity!.toHexString()})"`,
      );
    }
    return false;
  }
}

/** A turn's way of ending the agent: log why, and stop. */
export function stop(reason: string): "stop" {
  log(reason);
  return "stop";
}

/** Stop because the match isn't there to watch. */
export const matchGone = (matchId: bigint) =>
  stop(`Match #${matchId} does not exist (or was cancelled).`);

/**
 * An agent's main loop. Each turn reads the match fresh from the cache and
 * decides what to do, until one returns `stop(...)`. The next turn starts as
 * soon as this one settles, so a turn with nothing to do should wait for
 * `nextChange` (or return it).
 *
 * `nextChange` is taken before the turn reads any state, so a change that
 * lands while the turn works can't slip past: it's already settled.
 */
export async function takeTurns(
  changed: ChangeSignal,
  turn: (nextChange: Promise<void>) => Promise<"stop" | void>,
) {
  while ((await turn(changed.next())) !== "stop");
}

/** Run an agent's `main`, exiting when it finishes or fails. */
export function runAgent(main: () => Promise<void>) {
  main().then(
    () => process.exit(0),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}
