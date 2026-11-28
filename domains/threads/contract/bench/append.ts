// What one event appended costs the web app's thread, as its log grows: `appendLog` (src/list.ts), which the open thread
// calls on every event `sessions.log` sends, copies the whole log to add it. Each value is the median of `samples` batch
// means, each batch the same append to a log of a fixed length, after a warm-up batch. Run: `pnpm threads:bench`.
// `LEMMA_BENCH_SAMPLES` sets the samples (default 7).
import { cpus } from "node:os";
import type { SessionEvent } from "@lemma/sessions";
import { finish, record } from "../../../../packages/core/bench/budgets.ts";
import { appendLog } from "../src/list.ts";

const samples = Number(process.env.LEMMA_BENCH_SAMPLES ?? 7);
if (!Number.isInteger(samples) || samples < 1) throw new Error("LEMMA_BENCH_SAMPLES must be a positive integer");
const SIZES = [10, 1_000, 10_000];
/** Appends a batch makes at each size: about the same work, so each batch takes some tens of milliseconds. */
const batch = (size: number) => Math.max(200, Math.floor(2_000_000 / size));

const event = (seq: number): SessionEvent => ({
  seq,
  id: `e${seq}`,
  parent: seq === 1 ? null : `e${seq - 1}`,
  at: seq,
  data: { type: "custom", kind: "bench", data: { seq } },
});

console.log(`Node ${process.version} · ${process.platform}/${process.arch} · ${cpus()[0]?.model}`);
console.log(`Median batch means, ${samples} samples; brackets show min/max.\n`);
let sink = 0;
for (const size of SIZES) {
  const log = Array.from({ length: size }, (_, index) => event(index + 1));
  const next = [event(size + 1)];
  const count = batch(size);
  const run = () => {
    const start = performance.now();
    for (let n = 0; n < count; n++) sink += appendLog(log, next).length;
    return ((performance.now() - start) * 1_000) / count;
  };
  run();
  const values = Array.from({ length: samples }, run).sort((a, b) => a - b);
  const median = values[Math.floor(samples / 2)]!;
  const name = `Thread log append / ${size} events`;
  record(name, median, "us/op", values);
  console.log(
    `${name.padEnd(34)} ${median.toFixed(3).padStart(9)} µs/op  [${values[0]!.toFixed(3)}, ${values.at(-1)!.toFixed(3)}]  ${((median * 1_000) / size).toFixed(2)} ns per event held`,
  );
}
if (sink === 0) throw new Error("nothing was appended");
finish("threads-append", { sizes: SIZES, samples });
