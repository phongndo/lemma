// A host's memory after a plugin file is edited many times: a real host (scripts/e2e.ts's `startLemma`) with two plugin
// files in its home, one that is rewritten `LEMMA_BENCH_EDITS` times (default 100), and one that reports the host's
// memory. The host loads each version of an edited file as a module of its own (`<file>?lemma-v=<mtime>`, src/local.ts),
// and Node never unloads a module, so each edit may keep what it loaded. After each edit the bench waits until the host
// serves the new edition, which its file watcher reloads. The memory is read after a full garbage collection, at the
// start (once the first version has loaded) and after the last edit. Run: `pnpm host:bench`.
import { cpus } from "node:os";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { settled, startLemma } from "../../../scripts/e2e.ts";
import { finish, record } from "../../core/bench/budgets.ts";

const edits = Number(process.env.LEMMA_BENCH_EDITS ?? 100);
if (!Number.isInteger(edits) || edits < 1) throw new Error("LEMMA_BENCH_EDITS must be a positive integer");

/** Reports the host's memory after a full collection (`v8.setFlagsFromString` exposes `gc` to a new context). */
const probe = `import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Schema } from "effect";
import { definePlugin } from "@lemma/core";
import { Channels, serveChannel } from "@lemma/contracts";
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc");
const Memory = Schema.Struct({ rss: Schema.Number, heapUsed: Schema.Number, external: Schema.Number, loads: Schema.Number });
export default definePlugin({
  id: "probe",
  setup: function* (_, owner) {
    yield* owner.add(Channels, serveChannel({ kind: "call", id: "probe.memory", payload: Schema.Void, success: Memory }, () => {
      for (let i = 0; i < 3; i++) gc();
      const { rss, heapUsed, external } = process.memoryUsage();
      return { rss, heapUsed, external, loads: globalThis.editedLoads ?? 0 };
    }));
  },
});
`;

/** A plugin file of about 20 KB, as a plugin with some code is: a tool, a channel, and a table of text. */
const edited = (edition: number) => `import { Schema } from "effect";
import { definePlugin } from "@lemma/core";
import { Channels, serveChannel } from "@lemma/contracts";
import { ToolResult, Tools } from "@lemma/tools";
globalThis.editedLoads = (globalThis.editedLoads ?? 0) + 1;
const table = ${JSON.stringify(Array.from({ length: 200 }, (_, n) => `row ${n} of edition ${edition}: the build reads the session file and the test checks it`))};
export default definePlugin({
  id: "edited",
  version: "${edition}",
  setup: function* (_, owner) {
    yield* owner.add(Channels, serveChannel({ kind: "call", id: "edited.edition", payload: Schema.Void, success: Schema.Number }, () => ${edition}));
    yield* owner.add(Tools, {
      name: "lookup",
      description: "Looks a row up.",
      input: Schema.Struct({ row: Schema.Number }),
      execute: async ({ row }) => new ToolResult({ content: [{ type: "text", text: table[row] ?? "none" }] }),
    });
  },
});
`;

const lemma = await startLemma("lemma-bench-reload-", {
  prepare: async (home) => {
    await mkdir(join(home, "plugins"), { recursive: true });
    await writeFile(join(home, "plugins", "probe.ts"), probe);
    await writeFile(join(home, "plugins", "edited.ts"), edited(0));
  },
});
try {
  const { url, token } = JSON.parse(await readFile(join(lemma.home, "transport.json"), "utf8")) as { url: string; token: string };
  let request = 0;
  /** A channel's answer, through `/rpc/http` as Effect's RPC client sends one; undefined when it fails (its plugin being replaced). */
  const call = async (id: string): Promise<unknown> => {
    const response = await fetch(`${url}/rpc/http`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/ndjson" },
      body: `${JSON.stringify({ _tag: "Request", id: String(++request), tag: "Channel.Call", payload: { id }, headers: [] })}\n`,
    });
    for (const line of (await response.text()).split("\n")) {
      if (line === "") continue;
      const message = JSON.parse(line) as { _tag: string; exit?: { _tag: string; value?: unknown } };
      if (message._tag === "Exit") return message.exit?._tag === "Success" ? message.exit.value : undefined;
    }
    return undefined;
  };
  const served = (edition: number) =>
    settled(
      () => call("edited.edition") as Promise<number | undefined>,
      (now) => now === edition,
      20_000,
    );
  const memory = async () => {
    const read = (await settled(() => call("probe.memory") as Promise<{ rss: number; heapUsed: number; external: number; loads: number } | undefined>))!;
    if (read === undefined) throw new Error(`the probe did not answer; ${lemma.output()}`);
    return read;
  };
  if ((await served(0)) !== 0) throw new Error(`the first edition was not served; ${lemma.output()}`);
  const before = await memory();
  const start = performance.now();
  for (let edition = 1; edition <= edits; edition++) {
    const file = join(lemma.home, "plugins", "edited.ts");
    await writeFile(file, edited(edition));
    if ((await served(edition)) !== edition) throw new Error(`edition ${edition} was not served; ${lemma.output()}`);
  }
  const seconds = (performance.now() - start) / 1000;
  const after = await memory();
  // Each version is a module evaluated once: one load an edit, besides the first, or a version was loaded twice.
  if (after.loads !== edits + 1) throw new Error(`the edited file was loaded ${after.loads} times for ${edits} edits`);
  const MB = 1024 * 1024;
  record("Host RSS MB / start", before.rss / MB, "MB");
  record(`Host RSS MB / after ${edits} plugin edits`, after.rss / MB, "MB");
  record("Host heap MB / start", before.heapUsed / MB, "MB");
  record(`Host heap MB / after ${edits} plugin edits`, after.heapUsed / MB, "MB");
  record("Host heap growth per plugin edit bytes", (after.heapUsed - before.heapUsed) / edits, "bytes");
  record("Host RSS growth per plugin edit bytes", (after.rss - before.rss) / edits, "bytes");
  record("Host plugin edit to served ms", (seconds * 1000) / edits, "ms");
  console.log(`Node ${process.version} · ${process.platform}/${process.arch} · ${cpus()[0]?.model}\n`);
  const show = (name: string, read: typeof before) =>
    console.log(
      `${name.padEnd(22)} RSS ${(read.rss / MB).toFixed(1).padStart(7)} MB  heap ${(read.heapUsed / MB).toFixed(1).padStart(6)} MB  external ${(read.external / MB).toFixed(1).padStart(6)} MB`,
    );
  show("At the start", before);
  show(`After ${edits} edits`, after);
  console.log(
    `Per edit: heap ${((after.heapUsed - before.heapUsed) / edits / 1024).toFixed(1)} KB, RSS ${((after.rss - before.rss) / edits / 1024).toFixed(1)} KB; ` +
      `an edit took ${((seconds * 1000) / edits).toFixed(0)} ms to be served`,
  );
  finish("host-reload", { edits, pluginFileBytes: edited(edits).length });
} finally {
  await lemma.stop();
}
