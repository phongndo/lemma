import { formatDuration } from "@lemma/client/format";
import { batch, currentOwner, get, onCleanup, set, stateOf } from "@lemma/web";
import type { CompositionChange, SpanRecord } from "@lemma/contracts";
import { TraceChannels } from "@lemma/devtools";
import type { ClientService, PageTraceService } from "@lemma/web";
import { errorMessage } from "@lemma/contracts";

/**
 * A time with its unit: from 100ms, as the trajectory writes one (`formatDuration`: `614ms`, `1.8s`, `1m 15s`); below,
 * finer, as a span's time is often a fraction of a millisecond (`<0.01ms`, `3.46ms`, `45.7ms`).
 */
export const spanTime = (value: number): string => {
  if (!Number.isFinite(value) || value <= 0) return "0ms";
  if (value >= 99.95) return formatDuration(value);
  if (value < 0.01) return "<0.01ms";
  return value < 9.995 ? `${value.toFixed(2)}ms` : `${value.toFixed(1)}ms`;
};

/** How many spans a view holds of each trace: the newest. */
export const KEPT = 5000;

/** Where a trace comes from: the host's (over its channels), or the page's own (`PageTrace`). */
export interface TraceSource {
  readonly name: "host" | "page";
  /** The spans kept now, in the order they ended. */
  readonly spans: () => Promise<readonly SpanRecord[]>;
  /** Hears the spans that end from now on. Returns the end. */
  readonly follow: (heard: (spans: readonly SpanRecord[]) => void) => () => void;
  readonly changes: () => Promise<readonly CompositionChange[]>;
}

export const hostTrace = (client: ClientService): TraceSource => ({
  name: "host",
  spans: () => client.channel.call(TraceChannels.spans, { limit: KEPT }),
  follow: (heard) => client.follow(TraceChannels.follow, {}, heard),
  changes: () => client.channel.call(TraceChannels.changes, undefined),
});

export const pageTrace = (trace: PageTraceService): TraceSource => ({
  name: "page",
  spans: async () => trace.spans(),
  follow: (heard) => trace.subscribe(heard),
  changes: async () => trace.changes(),
});

/**
 * A trace while a view shows it: the spans kept, then those that end, and the composition's changes. Made in an
 * owner (a `root`, or a view instance's `owned`), whose end ends its follow; `refresh` reads both again.
 */
export function createTrace(source: TraceSource) {
  // The owner's, so they go when it ends.
  const owner = currentOwner()!;
  const spansState = stateOf<readonly SpanRecord[]>(owner, []);
  const changesState = stateOf<readonly CompositionChange[]>(owner, []);
  const errorState = stateOf<string | undefined>(owner, undefined);
  const spans = () => get(spansState);
  const changes = () => get(changesState);
  const error = () => get(errorState);
  const setSpans = (next: readonly SpanRecord[]) => set(spansState, next);
  const setChanges = (next: readonly CompositionChange[]) => set(changesState, next);
  const setError = (next: string | undefined) => set(errorState, next);
  // The ids of the spans held, kept beside them, so a batch is checked against them without building a set each time.
  let ids = new Set<string>();
  const replace = (next: readonly SpanRecord[]) => {
    const held = next.slice(-KEPT);
    ids = new Set(held.map((span) => span.id));
    setSpans(held);
  };
  const append = (fresh: readonly SpanRecord[]) => {
    const held = [...spans(), ...fresh];
    for (const span of fresh) ids.add(span.id);
    for (const span of held.splice(0, Math.max(0, held.length - KEPT))) ids.delete(span.id);
    setSpans(held);
  };
  // What the follow brings while a refresh is on its way: the answer may have been read before those spans ended.
  const arriving = new Set<SpanRecord[]>();
  const refresh = async () => {
    const during: SpanRecord[] = [];
    arriving.add(during);
    try {
      const [kept, changed] = await Promise.all([source.spans(), source.changes()]);
      const answered = new Set(kept.map((span) => span.id));
      batch(() => {
        replace([...kept, ...during.filter((span) => !answered.has(span.id))]);
        setChanges(changed);
        setError(undefined);
      });
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      arriving.delete(during);
    }
  };
  // Spans that end from now on; what ended before is read by `refresh`, so a span may arrive twice, and is kept once.
  onCleanup(
    source.follow((ended) => {
      for (const during of arriving) during.push(...ended);
      const fresh = ended.filter((span) => !ids.has(span.id));
      if (fresh.length > 0) append(fresh);
    }),
  );
  return { source, spans, changes, error, refresh };
}
export type TraceModel = ReturnType<typeof createTrace>;
