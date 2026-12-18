/**
 * Values by thread and key, for the threads visited lately: once more than `threads` threads have values, the one set
 * least lately loses them; with `perThread`, a thread keeps that many, the ones set least lately going first. A key is
 * its thread's own, as a turn's or a step's is. Plain data: what reads it reactively wraps it.
 */
export function keptByThread<T>(threads: number, perThread = Infinity) {
  const kept = new Map<string, Map<string, T>>();
  return {
    get: (thread: string, key: string): T | undefined => kept.get(thread)?.get(key),
    set: (thread: string, key: string, value: T): void => {
      let values = kept.get(thread);
      // Set last goes last, so the first is the one to forget.
      if (values !== undefined) kept.delete(thread);
      else values = new Map();
      kept.set(thread, values);
      values.delete(key);
      values.set(key, value);
      if (values.size > perThread) values.delete(values.keys().next().value!);
      if (kept.size > threads) kept.delete(kept.keys().next().value!);
    },
    /** How many threads have values, and how many values in all: for tests. */
    size: () => ({ threads: kept.size, values: [...kept.values()].reduce((sum, values) => sum + values.size, 0) }),
  };
}
