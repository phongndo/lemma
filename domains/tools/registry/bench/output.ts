// A tool that prints a lot: `bash` printing `LEMMA_BENCH_OUTPUT_MB` (default 200) MB through the registry, and the
// host process's peak resident memory while it runs. The registry hands a call's output, in order, to one fiber through
// a queue with no bound (src/registry.ts): published as `ToolOutput`, batched, when no one listens, or handed to the
// caller's listener (`ExecuteOptions.update`) chunk by chunk, each once the last one's has ended. Bash spills what it
// prints past the model's limit to a file, keeping only its ends (domains/tools/bash/src/output.ts). Each case runs in
// a process of its own, its peak (`maxRSS`) its own:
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
  console.log(`bash printing ${megabytes} MB; each case in a process of its own.\n`);
  const runs: Record<string, Measured> = {};
  for (const kind of CASES) {
    const out = execFileSync(process.execPath, [...process.execArgv, import.meta.filename, kind], { encoding: "utf8", maxBuffer: 1024 * 1024 });
    const measured = JSON.parse(out.trim().split("\n").at(-1)!) as Measured;
    runs[kind] = measured;
    record(`Tool output peak RSS MB / ${kind}`, measured.peakMB, "MB");
    record(`Tool output RSS growth MB / ${kind}`, measured.peakMB - measured.baseMB, "MB");
    record(`Tool output ms / ${kind}`, measured.seconds * 1000, "ms");
    console.log(
      `${kind.padEnd(14)} peak RSS ${measured.peakMB.toFixed(0).padStart(5)} MB (${(measured.peakMB - measured.baseMB).toFixed(0).padStart(5)} MB over its ${measured.baseMB.toFixed(0)} MB at the start), ${measured.seconds.toFixed(2)} s` +
        (kind === "published" ? "" : `, ${measured.chunks} chunks heard`),
    );
  }
  finish("tool-output", { megabytes, cases: CASES });
}
