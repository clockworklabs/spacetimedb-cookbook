import { tables, type DbConnection } from "../../src/module_bindings";

export const log = (message: string) =>
  console.log(`${new Date().toISOString().slice(11, 19)} ${message}`);

export function parseMatchId(script: string): bigint {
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
export function subscribeToMatch(
  conn: DbConnection,
  matchId: bigint,
): Promise<void> {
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
