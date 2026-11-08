/**
 * Turns callback-style "something changed" notifications into promises, so
 * they can be raced against other async work.
 *
 * It deliberately carries no data. Bursts of notifications coalesce: whoever
 * wakes up reads the latest state themselves, so we never process a backlog of
 * stale changes.
 *
 * Take the promise *before* starting work you want to race against it;
 * otherwise a change that lands in between is missed.
 */
export function changeSignal() {
  let resolve!: () => void;
  let pending = new Promise<void>((r) => (resolve = r));

  return {
    notify() {
      resolve();
      pending = new Promise<void>((r) => (resolve = r));
    },
    next(): Promise<void> {
      return pending;
    },
  };
}

export type ChangeSignal = ReturnType<typeof changeSignal>;

/**
 * Resolves to `work`'s result, or to null if `change` settles first. Note that
 * losing the race doesn't stop `work`; cancel it yourself if that matters.
 */
export function unlessChanged<T>(
  work: Promise<T>,
  change: Promise<void>,
): Promise<T | null> {
  return Promise.race([work, change.then(() => null)]);
}
