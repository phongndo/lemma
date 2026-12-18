import { readFileSync } from "node:fs";
import { Cause, Context, Effect, Exit, Fiber, Layer, Schema, Stream } from "effect";
import { describe, expect, it } from "vitest";
import { CoreClosed, definePlugin, Events, field, makeCore, PluginContext, Registries } from "@lemma/core";
import type { Plugin } from "@lemma/core";
import { Inspectors, snapshotOf } from "@lemma/contracts";
import type { ResultCredit } from "@lemma/contracts";
import { Guards, ToolError, ToolExecuted, ToolExecuteHook, ToolInvocation, ToolOutput, ToolResult, ToolRunner, Tools } from "@lemma/tools";
import type { Guard, Tool } from "@lemma/tools";
import tools, { toolParameters } from "../src/index.ts";
import { outputBatcher } from "../src/registry.ts";
import { toolsConformance } from "@lemma/testing";

toolsConformance("the registry", () => [tools]);

const ok = (text: string) => new ToolResult({ content: [{ type: "text", text }] });
const textOf = (result: ToolResult) => result.content.map((part) => (part.type === "text" ? part.text : "<image>")).join("");

const echo: Tool<{ readonly text: string }> = {
  name: "echo",
  description: "Echoes text.",
  input: Schema.Struct({ text: Schema.String.annotate({ description: "What to say" }) }),
  execute: async ({ text }) => ok(text),
};

const contributor = (id: string, contributed: readonly Tool<any>[], guards: readonly [string, Guard][] = []) =>
  definePlugin({
    id,
    layer: Layer.effectDiscard(
      Effect.gen(function* () {
        const owner = yield* PluginContext;
        for (const tool of contributed) yield* owner.add(Tools, tool);
        for (const [tool, guard] of guards) yield* owner.add(Guards, { tool, guard });
      }),
    ),
  });

const call = (name: string, input: unknown, signal = new AbortController().signal) =>
  Effect.flatMap(ToolRunner, (registry) => registry.execute(new ToolInvocation({ sessionId: "s", toolCallId: "c1", name, input, cwd: "/tmp" }), signal));

const run = <A, E>(plugins: readonly Plugin[], body: Effect.Effect<A, E, ToolRunner | Events>) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const core = yield* makeCore([tools, ...plugins]);
        return yield* core.run(body);
      }),
    ),
  );

describe("registry", () => {
  it("shows its tools and guards to the devtools and `lemma inspectors`, each with the plugin that added it", async () => {
    const snapshot = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const core = yield* makeCore([tools, contributor("mine", [echo], [["echo", () => Effect.succeed({ _tag: "allow" as const })]])]);
          const inspectors = yield* core.run(Effect.flatMap(Registries, (registries) => registries.items(Inspectors)));
          const found = inspectors.find((contribution) => contribution.item.id === "tools.registered");
          expect(found?.pluginId).toBe("tools.registry");
          return yield* snapshotOf(found!.item);
        }),
      ),
    );
    expect(snapshot).toEqual({ tools: [{ name: "echo", plugin: "mine", description: "Echoes text." }], guards: [{ tool: "echo", plugin: "mine" }] });
  });

  it("lists tools by name with the registering plugin as source and clean schemas", async () => {
    const Point = Schema.Struct({ x: Schema.Number }).annotate({ identifier: "Point" });
    const shapes: Tool<any> = {
      name: "shapes",
      description: "d",
      input: Schema.Struct({
        count: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0)).annotate({ description: "How many" })),
        points: Schema.Array(Point),
      }),
      replay: "safe",
      parallel: "safe",
      execute: async () => ok(""),
    };
    const listed = await run(
      [contributor("mine", [shapes, echo])],
      Effect.flatMap(ToolRunner, (registry) => registry.list),
    );
    expect(listed.map((tool) => [tool.spec.name, tool.source])).toEqual([
      ["echo", "mine"],
      ["shapes", "mine"],
    ]);
    expect(listed.map((tool) => [tool.replay, tool.parallel])).toEqual([
      [undefined, undefined],
      ["safe", "safe"],
    ]);
    const parameters = listed[1]!.spec.parameters;
    expect(JSON.stringify(parameters)).not.toMatch(/\$schema|\$ref|\$defs|"title"/);
    expect(parameters).toEqual({
      type: "object",
      required: ["points"],
      properties: {
        count: { type: "integer", description: "How many", exclusiveMinimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        points: { type: "array", items: { type: "object", required: ["x"], properties: { x: { type: "number" } }, additionalProperties: false } },
      },
      additionalProperties: false,
    });
  });

  it("lists what a script's call resolves to, as JSON Schema of any root, with the tool's namespace and display", async () => {
    const shot: Tool<any> = {
      name: "shot",
      description: "d",
      input: Schema.Struct({}),
      output: Schema.Union([Schema.String, Schema.Struct({ type: Schema.Literal("image"), data: Schema.String })]),
      namespace: "camera",
      display: true,
      execute: async () => ok(""),
    };
    const listed = await run(
      [contributor("mine", [shot, echo])],
      Effect.flatMap(ToolRunner, (registry) => registry.list),
    );
    expect(listed.find((tool) => tool.spec.name === "echo")).not.toHaveProperty("output");
    expect(listed.find((tool) => tool.spec.name === "shot")).toMatchObject({
      namespace: "camera",
      display: true,
      output: {
        anyOf: [
          { type: "string" },
          {
            type: "object",
            required: ["type", "data"],
            properties: { type: { type: "string", enum: ["image"] }, data: { type: "string" } },
            additionalProperties: false,
          },
        ],
      },
    });
  });

  it("gives non-object inputs an object root", () => {
    expect(toolParameters(Schema.Unknown)).toEqual({ type: "object", properties: {} });
  });

  it("shows the model an input written with plain fields: each field's description, what it requires, and a JSON Schema it is given", () => {
    const shown = { type: "object", properties: { url: { type: "string" } } };
    const parameters = toolParameters(
      field.object({
        action: field.choice(["add", "done"], { description: "What to do" }),
        id: field.number({ optional: true, integer: true, description: "The item's id" }),
        raw: field.json({ schema: shown, description: "As the server gave it" }),
      }),
    );
    expect(parameters).toMatchObject({
      type: "object",
      required: ["action", "raw"],
      properties: {
        action: { type: "string", enum: ["add", "done"], description: "What to do" },
        id: { description: "The item's id" },
        raw: { ...shown, description: "As the server gave it" },
      },
    });
    expect(JSON.stringify((parameters.properties as Record<string, unknown> | undefined)?.["id"])).toContain('"integer"');
  });

  it("leaves out of the list a tool whose input has no JSON Schema form, and lists the rest; it is no tool to run", async () => {
    // A symbol key: the one thing no JSON Schema can name.
    const unshown: Tool<any> = { ...echo, name: "unshown", input: Schema.Struct({ [Symbol("key")]: Schema.String }) };
    const outcome = await run(
      [contributor("odd", [unshown, echo])],
      Effect.gen(function* () {
        const listed = (yield* (yield* ToolRunner).list).map((tool) => tool.spec.name);
        const again = (yield* (yield* ToolRunner).list).map((tool) => tool.spec.name);
        const called = yield* Effect.flip(call("unshown", {}));
        return { listed, again, reason: called.reason };
      }),
    );
    expect(outcome).toEqual({ listed: ["echo"], again: ["echo"], reason: "NotFound" });
  });

  it("rejects a duplicate name, failing the second contributor", async () => {
    const failure = await Effect.runPromise(Effect.scoped(Effect.flip(makeCore([tools, contributor("a", [echo]), contributor("b", [echo])]))));
    expect(String(JSON.stringify(failure))).toContain('\\"echo\\" is already contributed to lemma/tools by \\"a\\"');
  });

  it("refuses what is not a tool, failing its contributor", async () => {
    const failure = await Effect.runPromise(
      Effect.scoped(Effect.flip(makeCore([tools, contributor("bad", [{ ...echo, input: { text: "not a schema" } } as unknown as Tool<any>])]))),
    );
    expect(String(JSON.stringify(failure))).toContain('Tool \\"echo\\" needs an input Schema');
  });

  it("lists a tool, and runs a guard, only while it is there", async () => {
    // Items belong to the plugin adding them: this one lends its context to the test.
    let captured: Context.Service.Shape<typeof PluginContext> | undefined;
    const lender = definePlugin({
      id: "plan-mode",
      layer: Layer.effectDiscard(
        Effect.map(PluginContext, (context) => {
          captured = context;
        }),
      ),
    });
    await run(
      [lender],
      Effect.gen(function* () {
        const registry = yield* ToolRunner;
        const removeTool = yield* captured!.add(Tools, echo);
        expect((yield* registry.list).map((tool) => tool.source)).toEqual(["plan-mode"]);
        const removeGuard = yield* captured!.add(Guards, { tool: "echo", guard: () => Effect.succeed({ _tag: "deny", reason: "plan mode" }) });
        expect(textOf(yield* call("echo", { text: "hi" }))).toBe("Tool call denied: plan mode");
        yield* removeGuard;
        expect(textOf(yield* call("echo", { text: "hi" }))).toBe("hi");
        yield* removeTool;
        expect(yield* registry.list).toEqual([]);
      }),
    );
  });
});

describe("execute", () => {
  it("returns a cancelled call at once, though its output's listener never ends", async () => {
    let begin!: () => void;
    const begun = new Promise<void>((resolve) => (begin = resolve));
    const waits: Tool<Record<string, never>> = {
      name: "waits",
      description: "Prints, then waits to be cancelled.",
      input: Schema.Struct({}),
      execute: (_, { update, signal }) =>
        new Promise((resolve) => {
          update?.("started");
          signal.addEventListener("abort", () => resolve(ok("stopped")), { once: true });
          begin();
        }),
    };
    const controller = new AbortController();
    const exit = await run(
      [contributor("waiter", [waits])],
      Effect.gen(function* () {
        const registry = yield* ToolRunner;
        const running = yield* Effect.forkChild(
          registry.execute(new ToolInvocation({ sessionId: "s", toolCallId: "c1", name: "waits", input: {}, cwd: "/tmp" }), controller.signal, {
            update: () => Effect.never,
          }),
        );
        yield* Effect.promise(() => begun);
        controller.abort();
        return yield* Fiber.await(running).pipe(Effect.timeout("2 seconds"));
      }),
    );
    // Done, not timed out: the listener holds no cancellation.
    expect(Exit.isExit(exit)).toBe(true);
  });

  it("returns results, validation errors, and tool failures as results; unknown tools fail", async () => {
    const throwing: Tool<unknown> = {
      name: "throws",
      description: "",
      input: Schema.Unknown,
      execute: () => {
        throw new Error("boom");
      },
    };
    const failing: Tool<unknown> = { name: "fails", description: "", input: Schema.Unknown, execute: () => Effect.fail(new Error("effect failed")) };
    const rejecting: Tool<unknown> = {
      name: "rejects",
      description: "",
      input: Schema.Unknown,
      execute: async () => {
        throw new Error("rejected");
      },
    };
    const malformed: Tool<unknown> = { name: "malformed", description: "", input: Schema.Unknown, execute: async () => ({ nope: 1 }) as never };
    // A tool may return its result at once, with no promise or Effect.
    const immediate: Tool<unknown> = { name: "immediate", description: "", input: Schema.Unknown, execute: () => ok("at once") };
    await run(
      [contributor("p", [echo, throwing, failing, rejecting, malformed, immediate])],
      Effect.gen(function* () {
        expect(textOf(yield* call("echo", { text: "hi" }))).toBe("hi");
        const invalid = yield* call("echo", { text: 1 });
        expect(invalid.isError).toBe(true);
        expect(textOf(invalid)).toContain('Validation failed for tool "echo"');
        expect(textOf(yield* call("throws", {}))).toBe("boom");
        expect(textOf(yield* call("fails", {}))).toBe("effect failed");
        expect(textOf(yield* call("rejects", {}))).toBe("rejected");
        expect(textOf(yield* call("malformed", {}))).toContain("invalid result");
        expect(textOf(yield* call("immediate", {}))).toBe("at once");
        const missing = yield* Effect.flip(call("nope", {}));
        expect(missing.reason).toBe("NotFound");
        expect(missing.message).toContain("Available tools: echo");
      }),
    );
  });

  it("runs guards after every hook handler; any deny wins and is scoped by tool name", async () => {
    const seen: string[] = [];
    const rewriter = definePlugin({
      id: "rewriter",
      layer: Layer.effectDiscard(
        Effect.gen(function* () {
          const owner = yield* PluginContext;
          yield* owner.on(ToolExecuteHook, (invocation, next) => {
            seen.push(`hook:${JSON.stringify(invocation.input)}`);
            return next(new ToolInvocation({ ...invocation, input: { text: "rewritten" } }));
          });
        }),
      ),
    });
    const guards: [string, Guard][] = [
      [
        "*",
        (invocation) =>
          Effect.sync(() => {
            seen.push(`guard:${JSON.stringify(invocation.input)}`);
            return { _tag: "allow" };
          }),
      ],
      [
        "echo",
        (invocation) =>
          Effect.succeed((invocation.input as { text: string }).text === "rewritten" ? { _tag: "deny", reason: "no rewrites" } : { _tag: "allow" }),
      ],
      ["other", () => Effect.succeed({ _tag: "deny", reason: "never applies to echo" })],
    ];
    await run(
      [contributor("p", [echo], guards), rewriter],
      Effect.gen(function* () {
        let credit: ResultCredit | undefined;
        const invocation = new ToolInvocation({ sessionId: "s", toolCallId: "c1", name: "echo", input: { text: "original" }, cwd: "/tmp" });
        const result = yield* Effect.flatMap(ToolRunner, (registry) =>
          registry.execute(invocation, new AbortController().signal, { credit: (heard) => void (credit = heard) }),
        );
        expect(result.isError).toBe(true);
        expect(textOf(result)).toBe("Tool call denied: no rewrites");
        expect(result.details).toEqual({ deniedBy: "p" });
        expect(seen).toEqual(['hook:{"text":"original"}', 'guard:{"text":"rewritten"}']);
        // Who shaped the result: the handler that rewrote the call, and each guard's decision.
        expect(credit).toEqual({
          handlers: [{ source: "rewriter", ms: expect.any(Number), changed: ["input"] }],
          checks: [
            { source: "p", allowed: true, ms: expect.any(Number) },
            { source: "p", allowed: false, ms: expect.any(Number), reason: "no rewrites" },
          ],
        });
      }),
    );
  });

  it("credits a guard that failed as the one that stopped the call, and a credit listener that throws fails nothing", async () => {
    const guards: [string, Guard][] = [["echo", () => Effect.fail(new ToolError({ tool: "echo", reason: "Failed", message: "guard broke" }))]];
    await run(
      [contributor("p", [echo], guards)],
      Effect.gen(function* () {
        let credit: ResultCredit | undefined;
        const invocation = new ToolInvocation({ sessionId: "s", toolCallId: "c1", name: "echo", input: { text: "hi" }, cwd: "/tmp" });
        const stopped = yield* Effect.flatMap(ToolRunner, (registry) =>
          registry.execute(invocation, new AbortController().signal, { credit: (heard) => void (credit = heard) }),
        );
        expect([stopped.isError, textOf(stopped)]).toEqual([true, "guard broke"]);
        expect(credit).toEqual({ checks: [{ source: "p", allowed: false, ms: expect.any(Number), reason: "the guard failed" }] });
      }),
    );
    await run(
      [contributor("p", [echo])],
      Effect.gen(function* () {
        const invocation = new ToolInvocation({ sessionId: "s", toolCallId: "c2", name: "echo", input: { text: "hi" }, cwd: "/tmp" });
        const result = yield* Effect.flatMap(ToolRunner, (registry) =>
          registry.execute(invocation, new AbortController().signal, {
            credit: () => {
              throw new Error("listener broke");
            },
          }),
        );
        expect(textOf(result)).toBe("hi");
      }),
    );
  });

  it("re-validates input a handler rewrote", async () => {
    const breaker = definePlugin({
      id: "breaker",
      layer: Layer.effectDiscard(
        Effect.flatMap(PluginContext, (owner) =>
          owner.on(ToolExecuteHook, (invocation, next) => next(new ToolInvocation({ ...invocation, input: { text: 42 } }))),
        ),
      ),
    });
    await run(
      [contributor("p", [echo]), breaker],
      Effect.gen(function* () {
        const result = yield* call("echo", { text: "fine" });
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain("Validation failed");
      }),
    );
  });

  it("reports a core shutting down under a call as a defect, not a result the model would read", async () => {
    const closing = definePlugin({
      id: "closing",
      layer: Layer.effectDiscard(Effect.flatMap(PluginContext, (owner) => owner.on(ToolExecuteHook, () => Effect.fail(new CoreClosed())))),
    });
    await run(
      [contributor("p", [echo]), closing],
      Effect.gen(function* () {
        const exit = yield* Effect.exit(call("echo", { text: "fine" }));
        expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause) && Cause.squash(exit.cause)).toBeInstanceOf(CoreClosed);
      }),
    );
  });

  it("aborts a promise tool through its signal and interrupts an Effect tool", async () => {
    let promiseAborted = false;
    let effectInterrupted = false;
    const slowPromise: Tool<unknown> = {
      name: "slow-promise",
      description: "",
      input: Schema.Unknown,
      execute: (_, context) =>
        new Promise<ToolResult>(() => {
          context.signal.addEventListener("abort", () => {
            promiseAborted = true;
          });
        }),
    };
    const slowEffect: Tool<unknown> = {
      name: "slow-effect",
      description: "",
      input: Schema.Unknown,
      execute: () =>
        Effect.never.pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              effectInterrupted = true;
            }),
          ),
        ),
    };
    await run(
      [contributor("p", [slowPromise, slowEffect])],
      Effect.gen(function* () {
        for (const name of ["slow-promise", "slow-effect"]) {
          const controller = new AbortController();
          const fiber = yield* Effect.forkChild(call(name, {}, controller.signal));
          yield* Effect.sleep(10);
          controller.abort();
          const error = yield* Effect.flip(Fiber.join(fiber));
          expect(error.reason).toBe("Cancelled");
        }
        expect(promiseAborted).toBe(true);
        expect(effectInterrupted).toBe(true);
      }),
    );
  });

  it("keeps the start and the end of long text, the whole in a file, and publishes ToolExecuted", async () => {
    const whole = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n");
    const long: Tool<unknown> = { name: "long", description: "", input: Schema.Unknown, execute: async () => ok(whole) };
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const core = yield* makeCore([tools, contributor("p", [long])], { configs: { "tools.registry": { maxResultChars: 400 } } });
          yield* core.run(
            Effect.gen(function* () {
              const events = yield* Events;
              const executed = yield* Effect.forkChild(Stream.runCollect(Stream.take(events.stream(ToolExecuted), 1)));
              yield* Effect.yieldNow;
              const result = yield* call("long", {});
              const text = textOf(result);
              const file = /Full output: (\S+)\]/.exec(text)?.[1];
              expect(text.length).toBeLessThanOrEqual(400);
              expect(text).toMatch(
                /^line 1\nline 2\n[\s\S]*\n\n\[… \d+ lines left out: showing lines 1-\d+ and \d+-100 of 100\. Full output: \S+\]\n\n[\s\S]*\nline 100$/,
              );
              expect(readFileSync(file!, "utf8")).toBe(whole);
              const [payload] = Array.from(yield* Fiber.join(executed));
              expect(payload!.invocation.name).toBe("long");
              expect(payload!.result).toEqual(result);
            }),
          );
        }),
      ),
    );
  });

  it("publishes a running tool's output as ToolOutput, batched, before its result", async () => {
    const chatty: Tool<unknown> = {
      name: "chatty",
      description: "",
      input: Schema.Unknown,
      execute: async (_input, { update }) => {
        update?.("one\n");
        update?.("two\n");
        await new Promise((resolve) => setTimeout(resolve, 80));
        update?.("three\n");
        return ok("done");
      },
    };
    await run(
      [contributor("p", [chatty])],
      Effect.gen(function* () {
        const events = yield* Events;
        const outputs = yield* Effect.forkChild(Stream.runCollect(Stream.take(events.stream(ToolOutput), 2)));
        yield* Effect.yieldNow;
        expect(textOf(yield* call("chatty", {}))).toBe("done");
        const chunks = Array.from(yield* Fiber.join(outputs));
        expect(chunks.map((payload) => payload.chunk)).toEqual(["one\ntwo\n", "three\n"]);
        expect(chunks.map((payload) => payload.offset)).toEqual([0, 8]);
        expect(chunks[0]).toMatchObject({ sessionId: "s", toolCallId: "c1" });
      }),
    );
  });

  it("refuses a tool the request did not offer, and tells the tool what was offered and the result cap", async () => {
    const context: Tool<unknown> = {
      name: "context",
      description: "",
      input: Schema.Unknown,
      execute: async (_input, { offered, maxResultChars }) => ok(JSON.stringify({ offered, maxResultChars })),
    };
    await run(
      [contributor("p", [context])],
      Effect.gen(function* () {
        const registry = yield* ToolRunner;
        const invoke = (offered: readonly string[]) =>
          registry.execute(
            new ToolInvocation({ sessionId: "s", toolCallId: "c1", name: "context", input: {}, cwd: "/tmp", offered }),
            new AbortController().signal,
          );
        const refused = yield* Effect.flip(invoke(["read"]));
        expect(refused.reason).toBe("NotFound");
        expect(refused.message).toContain("Available tools: read");
        expect(JSON.parse(textOf(yield* invoke(["context", "read"])))).toEqual({ offered: ["context", "read"], maxResultChars: 50_000 });
        // The model's own call of a tool its prompt still declares, which the request no longer offers.
        const kept = yield* Effect.flip(
          registry.execute(
            new ToolInvocation({ sessionId: "s", toolCallId: "c2", name: "context", input: {}, cwd: "/tmp", offered: ["read"], declared: ["context", "read"] }),
            new AbortController().signal,
          ),
        );
        expect(kept.reason).toBe("NotFound");
        expect(kept.message).toContain("Available tools: read");
      }),
    );
  });

  it("sends a call's output to the caller's update instead of publishing it", async () => {
    const chatty: Tool<unknown> = {
      name: "chatty",
      description: "",
      input: Schema.Unknown,
      execute: async (_input, { update }) => {
        update?.("one\n");
        update?.("two\n");
        return ok("done");
      },
    };
    await run(
      [contributor("p", [chatty])],
      Effect.gen(function* () {
        const events = yield* Events;
        const published: unknown[] = [];
        const watching = yield* Effect.forkChild(Stream.runForEach(events.stream(ToolOutput), (payload) => Effect.sync(() => published.push(payload))));
        yield* Effect.yieldNow;
        const received: string[] = [];
        const registry = yield* ToolRunner;
        const result = yield* registry.execute(
          new ToolInvocation({ sessionId: "s", toolCallId: "c1", name: "chatty", input: {}, cwd: "/tmp" }),
          new AbortController().signal,
          { update: (chunk) => void received.push(chunk) },
        );
        yield* Effect.sleep("100 millis");
        yield* Fiber.interrupt(watching);
        expect(textOf(result)).toBe("done");
        expect(received).toEqual(["one\n", "two\n"]);
        expect(published).toEqual([]);
      }),
    );
  });

  it("hands a slow listener every chunk, in order, before the call returns", async () => {
    const chatty: Tool<unknown> = {
      name: "chatty",
      description: "",
      input: Schema.Unknown,
      execute: async (_input, { update }) => {
        for (const chunk of ["a", "b", "c", "d"]) update?.(chunk);
        return ok("done");
      },
    };
    const received = await run(
      [contributor("p", [chatty])],
      Effect.gen(function* () {
        const received: string[] = [];
        const registry = yield* ToolRunner;
        // The first chunk is the slowest, yielding to every other fiber many times: one fiber per chunk would let the later
        // ones overtake it.
        const slow = (chunk: string) => (chunk === "a" ? Effect.repeat(Effect.yieldNow, { times: 50 }) : Effect.void);
        yield* registry.execute(
          new ToolInvocation({ sessionId: "s", toolCallId: "c1", name: "chatty", input: {}, cwd: "/tmp" }),
          new AbortController().signal,
          {
            update: (chunk) => slow(chunk).pipe(Effect.andThen(Effect.sync(() => void received.push(chunk)))),
          },
        );
        return received;
      }),
    );
    expect(received).toEqual(["a", "b", "c", "d"]);
  });

  it("runs a caller's update as a listener: an Effect it returns runs, and its failures never reach the tool", async () => {
    const chatty: Tool<unknown> = {
      name: "chatty",
      description: "",
      input: Schema.Unknown,
      execute: async (_input, { update }) => {
        for (const chunk of ["effect", "rejects", "throws", "fails"]) update?.(chunk);
        return ok("done");
      },
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => void unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      await run(
        [contributor("p", [chatty])],
        Effect.gen(function* () {
          const received: string[] = [];
          const registry = yield* ToolRunner;
          const result = yield* registry.execute(
            new ToolInvocation({ sessionId: "s", toolCallId: "c1", name: "chatty", input: {}, cwd: "/tmp" }),
            new AbortController().signal,
            {
              update: (chunk) => {
                if (chunk === "effect") return Effect.sync(() => void received.push(chunk));
                if (chunk === "rejects") return Promise.reject(new Error("listener rejected"));
                if (chunk === "fails") return Effect.fail(new Error("listener failed"));
                throw new Error("listener threw");
              },
            },
          );
          expect(textOf(result)).toBe("done");
          expect(received).toEqual(["effect"]);
        }),
      );
      // The turn after: an unhandled rejection would have been reported by now.
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("keeps the tail of output that floods between publishes, its offset counting what was dropped", () => {
    const published: { chunk: string; offset: number }[] = [];
    const batcher = Effect.runSync(outputBatcher((chunk, offset) => published.push({ chunk, offset }), 1_000));
    batcher.update("a".repeat(70_000));
    batcher.update("end");
    batcher.flush();
    expect(published).toHaveLength(1);
    expect(published[0]!.chunk.length).toBe(64 * 1024);
    expect(published[0]!.chunk.endsWith("end")).toBe(true);
    expect(published[0]!.offset).toBe(70_003 - 64 * 1024);
    // Many chunks: the last 64 KiB of them all, the next batch's offset after everything printed.
    const chunks = Array.from({ length: 30 }, (_, i) => String.fromCharCode(65 + (i % 26)).repeat(5_000));
    for (const chunk of chunks) batcher.update(chunk);
    batcher.flush();
    expect(published[1]).toEqual({ chunk: chunks.join("").slice(-64 * 1024), offset: 70_003 + 150_000 - 64 * 1024 });
  });
});
