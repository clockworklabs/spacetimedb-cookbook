import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DbConnection } from "../../src/module_bindings";

// Same variables as the web client (loaded from .env.local by the `pnpm`
// script), so the agents talk to whichever database the UI does.
const HOST = process.env.VITE_SPACETIMEDB_HOST ?? "ws://127.0.0.1:3000";
const DB_NAME = process.env.VITE_SPACETIMEDB_DB_NAME ?? "chess-tournament";

export const target = `${HOST}/${DB_NAME}`;

// Each agent keeps its token between runs, so it has a stable identity the
// database owner can authorise. Tokens are per server, hence per target.
// The directory is gitignored.
const TOKEN_DIR = join(import.meta.dirname, "..", ".tokens");

function tokenPath(agentName: string) {
  const safeTarget = target.replace(/[^a-zA-Z0-9.-]+/g, "_");
  return join(TOKEN_DIR, `${agentName}@${safeTarget}.token`);
}

function readToken(agentName: string): string | undefined {
  try {
    return readFileSync(tokenPath(agentName), "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Connect as the named agent, creating its identity on first use. */
export function connect(agentName: string): Promise<DbConnection> {
  return new Promise((resolve, reject) => {
    DbConnection.builder()
      .withUri(HOST)
      .withDatabaseName(DB_NAME)
      .withToken(readToken(agentName))
      .onConnect((conn, _identity, token) => {
        mkdirSync(TOKEN_DIR, { recursive: true });
        writeFileSync(tokenPath(agentName), token, { mode: 0o600 });
        resolve(conn);
      })
      .onConnectError((_ctx, err) => reject(err))
      .build();
  });
}
