/**
 * Values by thread and key, for the threads used lately: once more than `threads` threads have values, the one read or
 * set least lately loses them, so a thread visited (its values read as it draws) counts as used. With `perThread`, a
 * thread keeps that many, the ones set least lately going first. A key is its thread's own, as a turn's or a step's
 * is. Plain data: what reads it reactively wraps it.
 */
export function keptByThread<T>(threads: number, perThread = Infinity) {
  const kept = new Map<string, Map<string, T>>();
  /** The thread used last, which is last in `kept` already. */
  let latest: string | undefined;
  /** Moves `thread`'s values last, so the first is the one to forget. */
  const use = (thread: string, values: Map<string, T>) => {
    if (latest === thread) return;
    kept.delete(thread);
    kept.set(thread, values);
    latest = thread;
  };
  return {
    get: (thread: string, key: string): T | undefined => {
      const values = kept.get(thread);
      if (values === undefined) return undefined;
      use(thread, values);
      return values.get(key);
    },
    set: (thread: string, key: string, value: T): void => {
      const values = kept.get(thread) ?? new Map<string, T>();
      use(thread, values);
      values.delete(key);
      values.set(key, value);
      if (values.size > perThread) values.delete(values.keys().next().value!);
      if (kept.size > threads) kept.delete(kept.keys().next().value!);
    },
    /** How many threads have values, and how many values in all: for tests. */
    size: () => ({ threads: kept.size, values: [...kept.values()].reduce((sum, values) => sum + values.size, 0) }),
  };
}
