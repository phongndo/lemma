// A slow consumer on one WebSocket: the latency of an ordinary `Host.Info` call on a connection, idle, then once a
// stream on the same connection has a reader that stopped taking its elements. Each stream request has a bounded queue
// of 16 elements in the client, and the server sends a chunk only once the one before is acknowledged. A reader that
// put a full queue's chunk in on the socket's one reading fiber would hold every reply behind it (see `makeHostRpc` in
// @lemma/client); Effect 4.1.6 delivers each chunk on a fiber of its own. The stall is waited for, not timed: the
// stream's production stops changing once every buffer on the way is full. The call on the stalled connection is given
// `STALLED_CAP_MS` to answer, `STALLED_CALLS` times; another connection's call shows the host itself still answers. Streams of one-element
// and of 64-element chunks are measured, each on a connection of its own. Run: `pnpm transport:bench`.
// `LEMMA_BENCH_CALLS` sets the calls timed on each idle connection (default 500).
import { cpus } from "node:os";
import { Deferred, Duration, Effect, Layer, Option, Schema, Stream } from "effect";
import { Channels, serveChannel } from "@lemma/contracts";
import { definePlugin, PluginContext } from "@lemma/core";
import { settled } from "../../../../scripts/e2e.ts";
import { finish, record } from "../../../../packages/core/bench/budgets.ts";
import { withHost } from "../tests/harness.ts";
import type { Client, Host } from "../tests/harness.ts";

const calls = Number(process.env.LEMMA_BENCH_CALLS ?? 500);
if (!Number.isInteger(calls) || calls < 10) throw new Error("LEMMA_BENCH_CALLS must be an integer of at least 10");
const STALLED_CAP_MS = 3_000;
const STALLED_CALLS = 100;

/** Each stream's elements made so far, by its chunk's size. */
const produced = new Map<number, number>();
/** Streams whose chunks hold `size` elements each: one at a time, as an endless effect makes them, or a burst, as a log or a batch of events comes. */
const SIZES = [1, 64];
const element = (size: number) => {
  const n = (produced.get(size) ?? 0) + 1;
  produced.set(size, n);
  return `${n} ${"x".repeat(200)}`;
};
const firehose = definePlugin({
  id: "firehose",
  layer: Layer.effectDiscard(
    Effect.flatMap(PluginContext, (owner) =>
      Effect.forEach(SIZES, (size) =>
        owner.add(
          Channels,
          serveChannel({ kind: "stream", id: `firehose.${size}`, payload: Schema.Void, success: Schema.String }, () =>
            size === 1
              ? Stream.fromEffectRepeat(Effect.sync(() => element(1)))
              : Stream.forever(Stream.suspend(() => Stream.fromArray(Array.from({ length: size }, () => element(size))))),
          ),
        ),
      ),
    ).pipe(Effect.orDie),
  ),
});

const percentile = (values: readonly number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]!;
const info = (client: Client) =>
  Effect.gen(function* () {
    const start = performance.now();
    yield* client["Host.Info"]();
    return performance.now() - start;
  });

console.log(`Node ${process.version} · ${process.platform}/${process.arch} · ${cpus()[0]?.model}\n`);
/** On a fresh connection: `calls` calls while it is idle, then one once a stream of `size`-element chunks stalls on it, and calls on another meanwhile. */
const scenario = (host: Host, size: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const client = yield* host.connect("websocket");
      for (let n = 0; n < 50; n++) yield* info(client);
      const idle: number[] = [];
      for (let n = 0; n < calls; n++) idle.push(yield* info(client));
      // A reader that takes the first element, then never another.
      const first = yield* Deferred.make<void>();
      yield* Effect.forkScoped(
        Stream.runForEach(client["Channel.Open"]({ id: `firehose.${size}` }), () => Effect.andThen(Deferred.succeed(first, undefined), Effect.never)),
      );
      yield* Deferred.await(first);
      let last = -1;
      const held = yield* Effect.promise(() =>
        settled(async () => {
          const now = produced.get(size) ?? 0;
          const same = now === last;
          last = now;
          return same ? now : undefined;
        }),
      );
      if (held === undefined) return yield* Effect.die(new Error(`the stream of ${size}-element chunks never stalled`));
      // Calls while it stays stalled, each given the cap; the first that gets no answer ends them.
      const stalled: number[] = [];
      for (let n = 0; n < STALLED_CALLS; n++) {
        const taken = Option.getOrUndefined(yield* info(client).pipe(Effect.timeoutOption(Duration.millis(STALLED_CAP_MS))));
        if (taken === undefined) break;
        stalled.push(taken);
      }
      const other = yield* host.connect("websocket");
      const beside: number[] = [];
      for (let n = 0; n < 20; n++) beside.push(yield* info(other));
      return { size, idle, held, stalled, beside };
    }),
  );

console.log(`Node ${process.version} · ${process.platform}/${process.arch} · ${cpus()[0]?.model}\n`);
const results = await withHost((host) => Effect.forEach(SIZES, (size) => scenario(host, size)), {}, undefined, [firehose]);
for (const { size, idle, held, stalled, beside } of results) {
  const label = `${size}-element chunks`;
  const p50 = percentile(idle, 0.5);
  const p99 = percentile(idle, 0.99);
  record(`Host.Info idle connection p50 ms / ${label}`, p50, "ms", idle);
  record(`Host.Info idle connection p99 ms / ${label}`, p99, "ms", idle);
  const answered = stalled.length === STALLED_CALLS;
  record(`Host.Info stalled connection answered / ${label}`, stalled.length, "count");
  if (answered) record(`Host.Info stalled connection p50 ms / ${label}`, percentile(stalled, 0.5), "ms", stalled);
  record(`Host.Info other connection p50 ms / ${label}`, percentile(beside, 0.5), "ms", beside);
  console.log(`A stream of ${label}, its reader stopped (it stalled after ${held} elements):`);
  console.log(`  Host.Info on the connection, idle:     p50 ${p50.toFixed(3)} ms, p99 ${p99.toFixed(3)} ms (${calls} calls)`);
  console.log(
    `  Host.Info on it, the stream stalled:   ${answered ? `p50 ${percentile(stalled, 0.5).toFixed(3)} ms, p99 ${percentile(stalled, 0.99).toFixed(3)} ms (${STALLED_CALLS} calls)` : `no answer within ${STALLED_CAP_MS} ms, after ${stalled.length} answered`}`,
  );
  console.log(`  Host.Info on another connection:       p50 ${percentile(beside, 0.5).toFixed(3)} ms`);
}
finish("transport-stalled", { calls, stalledCapMs: STALLED_CAP_MS, chunkSizes: SIZES, producedBeforeStall: results.map((result) => result.held) });
