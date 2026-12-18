// A tool that prints a lot: `bash` printing `LEMMA_BENCH_OUTPUT_MB` (default 200) MB through the registry, and the
// host process's peak resident memory while it runs. The registry hands a call's output, in order, to one fiber through
// a queue with no bound (src/registry.ts): published as `ToolOutput`, batched, when no one listens, or handed to the
// caller's listener (`ExecuteOptions.update`) chunk by chunk, each once the last one's has ended. Bash spills what it
// prints past the model's limit to a file, keeping only its ends (domains/tools/bash/src/output.ts). Each case runs in
// a process of its own, its peak (`maxRSS`) its own, `RUNS` times:
//
// - `published`: no listener, as the agent runs a tool;
// - `listener`: a listener that takes each chunk at once, as a tool that runs others passes its own;
// - `slow listener`: one that takes a chunk a millisecond, a reader slower than the command prints.
//
// Run: `pnpm tools:bench`.
import { execFileSync } from "node:child_process";
import { cpus } from "node:os";
import { Effect } from "effect";
import { makeCore } from "@lemma/core";
import { ToolInvocation, ToolRunner } from "@lemma/tools";
import bash from "@lemma/tools-bash";
import { finish, record } from "../../../../packages/core/bench/budgets.ts";
import tools from "../src/index.ts";

const CASES = ["published", "listener", "slow listener"] as const;
type Case = (typeof CASES)[number];
const megabytes = Number(process.env.LEMMA_BENCH_OUTPUT_MB ?? 200);
if (!(megabytes > 0)) throw new Error("LEMMA_BENCH_OUTPUT_MB must be a positive number");
/** Runs of each case: one process's peak varies with when the collector runs. */
const RUNS = 5;

interface Measured {
  readonly baseMB: number;
  readonly peakMB: number;
  readonly seconds: number;
  readonly chunks: number;
}

/** In a process of its own: mounts the registry and bash, runs the command, and prints what it measured. */
const measure = async (kind: Case): Promise<Measured> => {
  const MB = 1024 * 1024;
  let chunks = 0;
  const update =
    kind === "published"
      ? undefined
      : kind === "listener"
        ? () => void chunks++
        : // A paced reader, not a wait for a condition: a millisecond a chunk.
          () => new Promise<void>((resolve) => setTimeout(() => resolve(void chunks++), 1));
  const command = `yes 'the build reads the session file and the test checks the plugin' | head -c ${Math.round(megabytes * 1e6)}`;
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const core = yield* makeCore([tools, bash]);
        const registry = yield* core.run(ToolRunner);
        const invocation = new ToolInvocation({ sessionId: "bench", toolCallId: "c1", name: "bash", input: { command, timeout: 600 }, cwd: process.cwd() });
        const baseMB = process.memoryUsage().rss / MB;
        const start = performance.now();
        const result = yield* registry.execute(invocation, new AbortController().signal, update === undefined ? {} : { update });
        if (result.isError) return yield* Effect.die(new Error(`bash failed: ${JSON.stringify(result.content)}`));
        // `maxRSS` is in KiB (libuv's, on every platform).
        return { baseMB, peakMB: process.resourceUsage().maxRSS / 1024, seconds: (performance.now() - start) / 1000, chunks };
      }),
    ),
  );
};

const child = process.argv[2] as Case | undefined;
if (child !== undefined) {
  console.log(JSON.stringify(await measure(child)));
} else {
  console.log(`Node ${process.version} · ${process.platform}/${process.arch} · ${cpus()[0]?.model}`);
  console.log(`bash printing ${megabytes} MB; each case ${RUNS} times, each in a process of its own: the median, and in brackets min/max.\n`);
  const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  for (const kind of CASES) {
    const runs = Array.from({ length: RUNS }, () => {
      const out = execFileSync(process.execPath, [...process.execArgv, import.meta.filename, kind], { encoding: "utf8", maxBuffer: 1024 * 1024 });
      return JSON.parse(out.trim().split("\n").at(-1)!) as Measured;
    });
    const peaks = runs.map((run) => run.peakMB);
    const growths = runs.map((run) => run.peakMB - run.baseMB);
    const times = runs.map((run) => run.seconds * 1000);
    record(`Tool output peak RSS MB / ${kind}`, median(peaks), "MB", peaks);
    record(`Tool output RSS growth MB / ${kind}`, median(growths), "MB", growths);
    record(`Tool output ms / ${kind}`, median(times), "ms", times);
    console.log(
      `${kind.padEnd(14)} peak RSS ${median(peaks).toFixed(0).padStart(5)} MB [${Math.min(...peaks).toFixed(0)}, ${Math.max(...peaks).toFixed(0)}], ` +
        `${median(growths).toFixed(0).padStart(4)} MB over its start, ${(median(times) / 1000).toFixed(2)} s` +
        (kind === "published" ? "" : `, ${runs[0]!.chunks} chunks heard`),
    );
  }
  finish("tool-output", { megabytes, cases: CASES, runs: RUNS });
}
