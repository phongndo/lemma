// What building one step's request costs as the branch grows: `prepareRequest` (src/kit/turn/request.ts), run as a
// turn runs it, copies the branch, derives the model's view of it for `AgentRequestHook`'s handlers, and builds the
// request's history from that view. Its branch has no compaction, so the view starts at the root; its prompt and tools
// are those its last request declared, so the request extends that one, as most do. The hook has no handlers, the
// store is an array, and each call starts from the same branch, so what grows with the branch is what is measured.
// Each value is the median of `samples` batch means, after a warm-up batch. Run: `pnpm agent:bench`.
// `LEMMA_BENCH_SAMPLES` sets the samples (default 7).
import { cpus } from "node:os";
import { Effect } from "effect";
import type { Context } from "effect";
import { Hooks, makeCore } from "@lemma/core";
import type { Events } from "@lemma/core";
import type { HostControl } from "@lemma/contracts";
import { emptyUsage } from "@lemma/llm";
import type { Llm, ModelInfo } from "@lemma/llm";
import { requestState } from "@lemma/sessions";
import type { EventData, SessionEvent, Sessions } from "@lemma/sessions";
import type { ToolRunner } from "@lemma/tools";
import { finish, record } from "../../../../packages/core/bench/budgets.ts";
import { makeTurn } from "../src/kit/turn/context.ts";
import { prepareRequest } from "../src/kit/turn/request.ts";
import type { TurnInput } from "../src/kit/turn.ts";

const samples = Number(process.env.LEMMA_BENCH_SAMPLES ?? 7);
if (!Number.isInteger(samples) || samples < 1) throw new Error("LEMMA_BENCH_SAMPLES must be a positive integer");
const SIZES = [10, 1_000, 10_000];
/** Requests a batch builds at each size: about the same work, so each batch takes some tens of milliseconds. */
const batch = (size: number) => Math.max(20, Math.floor(200_000 / size));

const model: ModelInfo = {
  ref: "bench/model",
  provider: "bench",
  id: "model",
  name: "Bench model",
  api: "bench",
  reasoning: false,
  thinkingLevels: [],
  input: ["text"],
  contextWindow: 1_000_000,
  maxTokens: 8_000,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const SYSTEM = "You are a coding agent. ".repeat(80);
const section = { id: "base", source: "agent.loop", text: SYSTEM };
const text = (n: number) => `Step ${n}: the build reads the session file and the test checks the plugin. `.repeat(3);

/** An agent's branch, `size` events long: turns of a prompt, a step that calls a tool, and a step that answers. */
const agentBranch = (size: number): SessionEvent[] => {
  const events: SessionEvent[] = [];
  const add = (data: EventData) => {
    const seq = events.length + 1;
    events.push({ seq, id: `e${seq}`, parent: seq === 1 ? null : `e${seq - 1}`, at: seq, data });
  };
  for (let turn = 0; events.length < size; turn++) {
    const turnId = `t${turn}`;
    add({ type: "turn-start", turnId, model: model.ref });
    add({ type: "message", turnId, message: { role: "user", content: [{ type: "text", text: text(turn) }], timestamp: 0 } });
    for (const step of ["tool", "answer"] as const) {
      const stepId = `${turnId}.${step}`;
      add({ type: "step-start", turnId, stepId });
      add({
        type: "request",
        turnId,
        stepId,
        model: model.ref,
        composition: "c",
        // The first request declares the prompt; the rest extend it.
        ...(events.length === 3
          ? {
              system: SYSTEM,
              tools: [],
              restart: "start" as const,
              contributions: [{ source: section.source, kind: "system" as const, label: section.id, chars: SYSTEM.length }],
            }
          : {}),
      });
      const call = { type: "toolCall" as const, id: `call${turn}`, name: "read", arguments: { path: "/src/index.ts" } };
      add({
        type: "message",
        turnId,
        stepId,
        message: {
          role: "assistant",
          content: [{ type: "text", text: text(turn) }, ...(step === "tool" ? [call] : [])],
          api: "bench",
          provider: "bench",
          model: "model",
          usage: emptyUsage,
          stopReason: step === "tool" ? "toolUse" : "stop",
          timestamp: 0,
        },
      });
      if (step === "tool") {
        add({
          type: "message",
          turnId,
          stepId,
          message: {
            role: "toolResult",
            toolCallId: call.id,
            toolName: call.name,
            content: [{ type: "text", text: text(turn) }],
            isError: false,
            timestamp: 0,
          },
        });
      }
      add({ type: "step-end", turnId, stepId });
    }
    add({ type: "turn-end", turnId, reason: "done" });
  }
  return events.slice(0, size);
};

/** A store that only appends, to the end of the branch the turn keeps: the request's event, and nothing is read back. */
let seq = 0;
/** What the store was asked to append: a request that extends the last is one `request` event with no `restart`. */
const appended: EventData[] = [];
const sessions = {
  append: (_sessionId: string, data: EventData, options?: { readonly parent?: string }) =>
    Effect.sync((): SessionEvent => {
      appended.push(data);
      return { seq: ++seq, id: `r${seq}`, parent: options?.parent ?? null, at: 0, data };
    }),
} as unknown as Context.Service.Shape<typeof Sessions>;

console.log(`Node ${process.version} · ${process.platform}/${process.arch} · ${cpus()[0]?.model}`);
console.log(`Median batch means, ${samples} samples; brackets show min/max.\n`);
await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const core = yield* makeCore([]);
      const hooks = yield* core.run(Hooks);
      const services = {
        sessions,
        llm: {} as Context.Service.Shape<typeof Llm>,
        tools: { list: Effect.succeed([]) } as unknown as Context.Service.Shape<typeof ToolRunner>,
        host: { composition: Effect.succeed({ id: "c", plugins: [] }) } as unknown as Context.Service.Shape<typeof HostControl>,
        hooks,
        events: {} as Context.Service.Shape<typeof Events>,
        sections: () => Effect.succeed([section]),
        trace: <A, E, R>(_: string, effect: Effect.Effect<A, E, R>) => effect,
        newId: () => `s${++seq}`,
      };
      const input = { sessionId: "s", turnId: "bench", cwd: "/work", model, prompts: [] } as unknown as TurnInput;
      for (const size of SIZES) {
        const branch = agentBranch(size);
        const state = requestState(branch);
        if (state.sections === undefined) throw new Error("the branch declares no prompt");
        const count = batch(size);
        const run = Effect.gen(function* () {
          let taken = 0;
          for (let n = 0; n < count; n++) {
            const turn = makeTurn(services, { maxSteps: 100, keepCancelled: false, parallelTools: 1 } as never, input);
            turn.log.lastId = branch.at(-1)!.id;
            turn.log.branch = branch.slice();
            turn.log.request = state;
            const start = performance.now();
            const { request } = yield* prepareRequest(turn, `step${n}`, model);
            taken += performance.now() - start;
            const logged = appended.splice(0);
            if (logged.length !== 1 || logged[0]!.type !== "request" || logged[0]!.restart !== undefined) {
              throw new Error(`a step's request did not extend the last one: it logged ${JSON.stringify(logged.map((data) => data.type))}`);
            }
            if (request.messages.length === 0) throw new Error("the request has no history");
          }
          return (taken * 1_000) / count;
        });
        yield* core.run(run);
        const values: number[] = [];
        for (let sample = 0; sample < samples; sample++) values.push(yield* core.run(run));
        values.sort((a, b) => a - b);
        const median = values[Math.floor(samples / 2)]!;
        const name = `Step request / ${size} events, uncompacted`;
        record(name, median, "us/op", values);
        console.log(
          `${name.padEnd(42)} ${median.toFixed(3).padStart(10)} µs/op  [${values[0]!.toFixed(3)}, ${values.at(-1)!.toFixed(3)}]  ${((median * 1_000) / size).toFixed(1)} ns per branch event`,
        );
      }
    }),
  ),
);
finish("agent-request", { sizes: SIZES, samples });
