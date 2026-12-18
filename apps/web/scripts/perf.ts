import { mkdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import { chromium } from "playwright";
import type { Page } from "playwright";
import { makeCore } from "@lemma/core";
import { pathsPlugin } from "@lemma/contracts/testing";
import { emptyUsage } from "@lemma/llm";
import { Sessions } from "@lemma/sessions";
import type { EventData } from "@lemma/sessions";
import sessions from "../../../domains/sessions/files/src/index.ts";
import { finish, record } from "../../../packages/core/bench/budgets.ts";
import { startLemma } from "../../../scripts/e2e.ts";

/**
 * The web app's timings on a long thread, in Chromium, against a real host serving the built app (`apps/web/dist`,
 * its `staticDir`), whose model is the scripted provider (scripts/mock-openai.ts). Its home has a thread of
 * `LEMMA_BENCH_MESSAGES` messages (default 1,000: a prompt and an answer a turn), written by the sessions store, and a
 * short one. Every time is taken in the page (`performance.now()`, animation frames, a `longtask` observer):
 *
 * - switching from the short thread to the long one, from the click on its row to the end of the first frame that
 *   paints its last message on screen (the first switch, then the median of the later ones);
 * - a keystroke in the composer on the long thread, from its `keydown` to the end of the next animation frame after
 *   the character is in the field;
 * - a streamed answer in the long thread (a tool call, then a long answer, a word every `PACE_MS`): each redraw, from
 *   the DOM's change to the end of the frame that paints it, the frames' intervals, and the long tasks (over 50 ms).
 *
 *   nix develop .#browser -c pnpm perf:web
 */

const messages = Number(process.env.LEMMA_BENCH_MESSAGES ?? 1_000);
if (!Number.isInteger(messages) || messages < 2) throw new Error("LEMMA_BENCH_MESSAGES must be an integer of at least 2");
const KEYS = 40;
const SWITCHES = 6;
const PACE_MS = 10;
const dist = resolve(import.meta.dirname, "..", "dist");
if (!existsSync(join(dist, "index.html"))) throw new Error(`${dist} has no build: run \`pnpm --filter @lemma/web-app build\` (\`pnpm perf:web\` does)`);
const LONG = "Long thread";
const SHORT = "Short thread";
const LAST_LONG = "the last answer of the long thread";
const LAST_SHORT = "the answer of the short thread";

const percentile = (values: readonly number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]!;
const median = (values: readonly number[]) => percentile(values, 0.5);

/** A paragraph of an answer, with a code block in every fifth, as a coding agent's answers have. */
const answer = (n: number) =>
  `Turn ${n}: the session log reader keeps the file's offset, so a reload reads on from where it stopped. ` +
  `The test checks that the plugin's index is rebuilt when the file is truncated, and that a missing line is reported.` +
  (n % 5 === 0 ? `\n\n\`\`\`ts\nconst read = (offset: number) => log.slice(offset).split("\\n").filter(Boolean);\n\`\`\`` : "");

/** The long thread and the short one, written through the sessions store into the host's home before it starts. */
const seed = async (home: string): Promise<{ readonly long: string; readonly short: string }> => {
  const cwd = join(home, "code", "bench");
  await mkdir(cwd, { recursive: true });
  const thread = (title: string, turns: number, last: string) =>
    Effect.gen(function* () {
      const store = yield* Sessions;
      const { id } = yield* store.create({ cwd });
      const append = (data: EventData) => store.append(id, data);
      yield* append({ type: "title", title });
      for (let n = 1; n <= turns; n++) {
        const turnId = `t${n}`;
        const stepId = `${turnId}.1`;
        yield* append({ type: "turn-start", turnId, model: "mock/scripted" });
        yield* append({
          type: "message",
          turnId,
          message: { role: "user", content: [{ type: "text", text: `Question ${n}: why does the reader skip a line?` }], timestamp: n },
        });
        yield* append({ type: "step-start", turnId, stepId });
        yield* append({
          type: "message",
          turnId,
          stepId,
          message: {
            role: "assistant",
            content: [{ type: "text", text: n === turns ? `${answer(n)}\n\nThis is ${last}.` : answer(n) }],
            api: "openai-completions",
            provider: "mock",
            model: "scripted",
            usage: emptyUsage,
            stopReason: "stop",
            timestamp: n,
          },
        });
        yield* append({ type: "step-end", turnId, stepId });
        yield* append({ type: "turn-end", turnId, reason: "done" });
      }
      return id;
    });
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const core = yield* makeCore([pathsPlugin(home, { cwd }), sessions]);
        const long = yield* core.run(thread(LONG, Math.floor(messages / 2), LAST_LONG));
        const short = yield* core.run(thread(SHORT, 1, LAST_SHORT));
        return { long, short };
      }),
    ),
  );
};

/** What the host's environment keeps of this one's (as the UI check's hosts do): a provider's key in the shell would set up a provider. */
const KEEP = new Set(["PATH", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "SYSTEMROOT", "SystemRoot", "COMSPEC", "PATHEXT"]);
let ids: { readonly long: string; readonly short: string } | undefined;
const seeding = performance.now();
const lemma = await startLemma("lemma-bench-web-", {
  plugins: { "transport.server": { config: { port: 0, staticDir: dist } } },
  paceMs: PACE_MS,
  env: (home) => ({ ...Object.fromEntries(Object.keys(process.env).flatMap((name) => (KEEP.has(name) ? [] : [[name, undefined]]))), HOME: home }),
  prepare: async (home) => {
    ids = await seed(home);
  },
});
const started = (performance.now() - seeding) / 1000;
const executablePath = process.env.LEMMA_CHROMIUM;
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });

/**
 * In the page: clicks the sidebar row titled `row`, and resolves with the time until the end of the first frame that
 * paints an element whose own text has `marker` on screen; -1 after 30 seconds. Each frame is checked in the task after
 * it, as the keystrokes and redraws are: what the frame's resize observers place (the scroll to a thread's end) shows
 * in it.
 */
const switchTo = (page: Page, row: string, marker: string) =>
  page.evaluate(
    ([row, marker]) =>
      new Promise<number>((resolve) => {
        const link = [...document.querySelectorAll<HTMLElement>(".thread-open")].find((element) => element.textContent?.includes(row));
        if (link === undefined) return resolve(-2);
        const shown = () => {
          const found = document.evaluate(
            `//*[contains(text(), ${JSON.stringify(marker)})]`,
            document.body,
            null,
            XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
            null,
          );
          for (let at = 0; at < found.snapshotLength; at++) {
            const box = (found.snapshotItem(at) as Element).getBoundingClientRect();
            if (box.height > 0 && box.bottom > 0 && box.top < innerHeight) return true;
          }
          return false;
        };
        const start = performance.now();
        link.click();
        const after = new MessageChannel();
        after.port1.onmessage = () => {
          const now = performance.now();
          const done = shown() ? now - start : now - start > 30_000 ? -1 : undefined;
          if (done === undefined) return void requestAnimationFrame(painted);
          after.port1.close();
          resolve(done);
        };
        // The frame, then the task after it, once that frame has painted.
        const painted = () => after.port2.postMessage(undefined);
        requestAnimationFrame(painted);
      }),
    [row, marker] as const,
  );

try {
  const { url, token } = JSON.parse(readFileSync(join(lemma.home, "transport.json"), "utf8")) as { url: string; token: string };
  if (ids === undefined) throw new Error("the threads were not seeded");
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  // Every long task the page runs, from its start: what a switch blocked the page for.
  await page.addInitScript(() => {
    const tasks: number[] = [];
    (window as unknown as { tasks: number[] }).tasks = tasks;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) tasks.push(entry.duration);
    }).observe({ type: "longtask" });
  });
  const tasksSoFar = () => page.evaluate(() => (window as unknown as { tasks: number[] }).tasks.length);
  const tasksSince = (from: number) => page.evaluate((from) => (window as unknown as { tasks: number[] }).tasks.slice(from), from);
  await page.goto(`${url}/threads/${ids.short}?token=${encodeURIComponent(token)}`);
  await page.waitForSelector(`text=${LAST_SHORT}`, { timeout: 30_000 });
  await page.waitForSelector(`.thread-open:has-text('${LONG}')`);

  // Switching: short to long, back, and again; the first switch reads the long thread's log from the host.
  const switches: number[] = [];
  /** The longest task of each switch to the long thread. */
  const blocked: number[] = [];
  for (let n = 0; n < SWITCHES; n++) {
    const before = await tasksSoFar();
    const taken = await switchTo(page, LONG, LAST_LONG);
    if (taken < 0) throw new Error(`switching to the long thread did not show its last message (${taken}); ${lemma.output()}`);
    switches.push(taken);
    blocked.push(Math.max(0, ...(await tasksSince(before))));
    if ((await switchTo(page, SHORT, LAST_SHORT)) < 0) throw new Error("switching back to the short thread did not show its message");
  }
  await switchTo(page, LONG, LAST_LONG);

  // Keystrokes in the composer, one at a time, each timed in the page from its keydown.
  const composer = page.locator(".composer-dock textarea");
  await composer.click();
  await page.evaluate(() => {
    const field = document.querySelector<HTMLTextAreaElement>(".composer-dock textarea")!;
    const times: number[] = [];
    (window as unknown as { keyTimes: number[] }).keyTimes = times;
    field.addEventListener(
      "keydown",
      (event) => {
        const pressed = event.timeStamp;
        const typed = () => {
          field.removeEventListener("input", typed);
          // The frame after the character is in the field, then the task after it, once that frame has painted.
          requestAnimationFrame(() => {
            const after = new MessageChannel();
            after.port1.onmessage = () => times.push(performance.now() - pressed);
            after.port2.postMessage(undefined);
          });
        };
        field.addEventListener("input", typed);
      },
      { capture: true },
    );
  });
  const text = "the reader skips a line when the file ends early";
  for (let n = 0; n < KEYS; n++) {
    await page.keyboard.press(text[n % text.length]!);
    await page.waitForFunction((count) => (window as unknown as { keyTimes: number[] }).keyTimes.length >= count, n + 1);
  }
  const keys = await page.evaluate(() => (window as unknown as { keyTimes: number[] }).keyTimes);
  await composer.fill("");

  // A streamed answer: the redraws, the frames, and the long tasks while it streams.
  await page.evaluate(() => {
    const seen = { redraws: [] as number[], frames: [] as number[], longTasks: [] as number[], first: 0, last: 0 };
    (window as unknown as { streaming: typeof seen }).streaming = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.longTasks.push(entry.duration);
    }).observe({ type: "longtask" });
    const scroller = document.querySelector(".chat-view") ?? document.body;
    new MutationObserver(() => {
      const changed = performance.now();
      if (seen.first === 0) seen.first = changed;
      seen.last = changed;
      requestAnimationFrame(() => {
        const after = new MessageChannel();
        after.port1.onmessage = () => seen.redraws.push(performance.now() - changed);
        after.port2.postMessage(undefined);
      });
    }).observe(scroller, { childList: true, subtree: true, characterData: true });
    let previous = performance.now();
    const frame = (now: number) => {
      seen.frames.push(now - previous);
      previous = now;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await composer.fill("Show me the packages at length");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".send.stop", { timeout: 30_000 });
  await page.waitForSelector(".send.stop", { state: "detached", timeout: 60_000 });
  await page.waitForSelector("text=Everything works end to end");
  const streaming = await page.evaluate(
    () => (window as unknown as { streaming: { redraws: number[]; frames: number[]; longTasks: number[]; first: number; last: number } }).streaming,
  );
  await page.close();

  const streamedMs = streaming.last - streaming.first;
  const longTotal = streaming.longTasks.reduce((sum, value) => sum + value, 0);
  record("Web thread switch ms / first", switches[0]!, "ms");
  record("Web thread switch ms / later median", median(switches.slice(1)), "ms", switches.slice(1));
  record("Web thread switch longest task ms / first", blocked[0]!, "ms");
  record("Web thread switch longest task ms / later median", median(blocked.slice(1)), "ms", blocked.slice(1));
  record("Web keystroke to paint p50 ms", median(keys), "ms", keys);
  record("Web keystroke to paint p95 ms", percentile(keys, 0.95), "ms", keys);
  record("Web streamed redraw to paint p50 ms", median(streaming.redraws), "ms", streaming.redraws);
  record("Web streamed redraw to paint p95 ms", percentile(streaming.redraws, 0.95), "ms", streaming.redraws);
  record("Web streaming frame interval p95 ms", percentile(streaming.frames, 0.95), "ms");
  record("Web streaming long tasks", streaming.longTasks.length, "count");
  record("Web streaming long task ms", longTotal, "ms");
  record("Web streaming long task ms per redraw", longTotal / Math.max(1, streaming.redraws.length), "ms");
  console.log(`Node ${process.version} · ${process.platform}/${process.arch} · ${cpus()[0]?.model} · ${browser.version()}`);
  console.log(`A thread of ${messages} messages, the built app from dist; the host seeded and started in ${started.toFixed(1)} s.\n`);
  console.log(
    `Switch to the long thread:   first ${switches[0]!.toFixed(0)} ms, then median ${median(switches.slice(1)).toFixed(0)} ms (${SWITCHES - 1} switches); its longest task ${blocked[0]!.toFixed(0)} ms, then ${median(blocked.slice(1)).toFixed(0)} ms`,
  );
  console.log(
    `Keystroke to paint:          p50 ${median(keys).toFixed(1)} ms, p95 ${percentile(keys, 0.95).toFixed(1)} ms, max ${Math.max(...keys).toFixed(1)} ms (${KEYS} keys)`,
  );
  console.log(
    `Streamed answer:             ${streaming.redraws.length} redraws over ${(streamedMs / 1000).toFixed(1)} s (a word every ${PACE_MS} ms); redraw to paint p50 ${median(streaming.redraws).toFixed(1)} ms, p95 ${percentile(streaming.redraws, 0.95).toFixed(1)} ms`,
  );
  console.log(
    `                             frames p50 ${median(streaming.frames).toFixed(1)} ms, p95 ${percentile(streaming.frames, 0.95).toFixed(1)} ms, max ${Math.max(...streaming.frames).toFixed(0)} ms; ` +
      `${streaming.longTasks.length} long tasks, ${longTotal.toFixed(0)} ms in all, the longest ${Math.max(0, ...streaming.longTasks).toFixed(0)} ms`,
  );
  finish("web-perf", { messages, keys: KEYS, switches: SWITCHES, paceMs: PACE_MS, browser: browser.version() });
} finally {
  await browser.close();
  await lemma.stop();
}
