import { SenderError, t } from "spacetimedb/server";
import spacetimedb from "../schema";

export const setName = spacetimedb.reducer(
  { name: t.string() },
  (ctx, { name }) => {
    const trimmed = name.trim();
    if (trimmed.length === 0 || trimmed.length > 32) {
      throw new SenderError("Name must be between 1 and 32 characters");
    }
    const existing = ctx.db.user.identity.find(ctx.sender);
    if (existing) {
      ctx.db.user.identity.update({ ...existing, name: trimmed });
    } else {
      ctx.db.user.insert({ identity: ctx.sender, name: trimmed });
    }
  },
);
