import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { arch, platform, release, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Context, Deferred, Effect, Fiber, Layer, Option, Schema, Stream } from "effect";
import { createProvider, envApiKeyAuth, fauxAssistantMessage, fauxProvider, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { ClassifierContext, ClassifierOptions, Provider, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { typesafeProvider } from "@earendil-works/pi-ai/providers/typesafe";
import { Events, PluginContext, definePlugin, makeCore } from "@lemma/core";
import { Llm, LlmError, LlmRequest, LlmRequestHook, ModelsChanged, Providers, StreamEvent } from "@lemma/llm";
import { CredentialError, Credentials } from "@lemma/credentials";
import type { Credential } from "@lemma/credentials";
import { deviceId } from "../src/device.ts";
import { credentialStore, runner } from "../src/auth.ts";
import { makeEventMapper } from "../src/convert.ts";
import { makeLlmPlugin } from "../src/index.ts";
import { envContext, fakeCredentials, fakeHost, noticeRecorder, offline, runWith, signInAnswers } from "./helpers.ts";
import { llmConformance } from "@lemma/testing";

const decodeEvent = Schema.decodeUnknownSync(StreamEvent, { onExcessProperty: "error" });

const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }], timestamp: 1 });

llmConformance("pi-ai", (scenario) => {
  const faux = fauxProvider({ provider: "conformance", ...(scenario === "abort" ? { tokensPerSecond: 20 } : {}) });
  let signal: AbortSignal | undefined;
  faux.setResponses([
    (_, options) => {
      signal = options?.signal;
      return scenario === "failure"
        ? fauxAssistantMessage([fauxText("partial")], { stopReason: "error", errorMessage: "Invalid request" })
        : scenario === "abort"
          ? fauxAssistantMessage("a long answer ".repeat(50))
          : fauxAssistantMessage([fauxText("Hello there"), fauxToolCall("echo", { text: "x" }, { id: "call-1" })], { stopReason: "toolUse" });
    },
  ]);
  const { plugins } = setup({ providers: () => [faux.provider] });
  return { plugins: [...plugins, fakeHost().plugin], model: `conformance/${faux.getModel().id}`, aborted: () => signal?.aborted ?? false };
});

function setup(options: { providers?: () => readonly Provider[]; env?: Record<string, string> } = {}) {
  const faux = fauxProvider({
    provider: "faux",
    models: [
      { id: "plain", reasoning: false },
      { id: "thinker", reasoning: true },
    ],
  });
  const credentials = fakeCredentials();
  const answers = signInAnswers(() => Effect.succeed("sk-test"));
  const llm = makeLlmPlugin({ fetch: offline, providers: options.providers ?? (() => [faux.provider]), authContext: envContext(options.env) });
  return { faux, credentials, answers, plugins: [credentials.plugin, answers.plugin, llm] as const };
}

const collect = (request: LlmRequest) => Effect.flatMap(Llm, (llm) => Stream.runCollect(llm.stream(request)));

describe("stream", () => {
  it("maps text and tool calls to schema-conformant events", async () => {
    const { faux, plugins } = setup();
    faux.setResponses([fauxAssistantMessage([fauxText("Hello there"), fauxToolCall("echo", { text: "x" }, { id: "call-1" })], { stopReason: "toolUse" })]);
    const events = await runWith(
      plugins,
      collect(
        new LlmRequest({
          model: "faux/plain",
          system: "Be brief",
          messages: [user("hi")],
          tools: [{ name: "echo", description: "Echo", parameters: { type: "object", properties: { text: { type: "string" } } } }],
        }),
      ),
    );

    events.forEach((event) => decodeEvent(event));
    expect(events[0]).toEqual({ type: "start" });
    expect(
      events
        .filter((e) => e.type === "text-delta")
        .map((e) => e.delta)
        .join(""),
    ).toBe("Hello there");
    expect(events.find((e) => e.type === "toolcall-start")).toMatchObject({ index: 1, id: "call-1", name: "echo" });
    expect(events.find((e) => e.type === "toolcall-end")).toMatchObject({
      toolCall: { type: "toolCall", id: "call-1", name: "echo", arguments: { text: "x" } },
    });
    const last = events.at(-1)!;
    expect(last.type).toBe("done");
    expect(events.filter((e) => e.type === "done" || e.type === "error")).toHaveLength(1);
    if (last.type === "done") {
      expect(last.message).toMatchObject({ role: "assistant", provider: "faux", model: "plain", stopReason: "toolUse" });
      expect(last.message.content).toHaveLength(2);
    }
  });

  it("streams thinking and passes the reasoning level", async () => {
    const { faux, plugins } = setup();
    const seen: (SimpleStreamOptions | undefined)[] = [];
    const reply = (_: unknown, options: SimpleStreamOptions | undefined) => {
      seen.push(options);
      return fauxAssistantMessage([fauxThinking("Let me think"), fauxText("42")]);
    };
    faux.setResponses([reply, reply]);
    const events = await runWith(
      plugins,
      collect(
        new LlmRequest({
          model: "faux/thinker",
          messages: [user("q")],
          thinking: "high",
          sessionId: "s1",
        }),
      ),
    );
    await runWith(plugins, collect(new LlmRequest({ model: "faux/thinker", messages: [user("q")], thinking: "off" })));

    expect(
      events
        .filter((e) => e.type === "thinking-delta")
        .map((e) => e.delta)
        .join(""),
    ).toBe("Let me think");
    expect(seen[0]).toMatchObject({ reasoning: "high", sessionId: "s1" });
    expect(seen[1]?.reasoning).toBeUndefined();
  });

  it("aborts the provider request when the consumer stops", async () => {
    const faux = fauxProvider({ provider: "slow", tokensPerSecond: 20 });
    const { plugins } = setup({ providers: () => [faux.provider] });
    let signal: AbortSignal | undefined;
    faux.setResponses([
      (_, options) => {
        signal = options?.signal;
        return fauxAssistantMessage("a long answer ".repeat(50));
      },
    ]);
    const events = await runWith(
      plugins,
      Effect.flatMap(Llm, (llm) =>
        Stream.runCollect(llm.stream(new LlmRequest({ model: `slow/${faux.getModel().id}`, messages: [user("go")] })).pipe(Stream.take(2))),
      ),
    );

    expect(events).toHaveLength(2);
    expect(signal?.aborted).toBe(true);
  });

  it("ends an aborted provider response with an error event", async () => {
    const { faux, plugins } = setup();
    faux.setResponses([fauxAssistantMessage([fauxText("partial")], { stopReason: "aborted", errorMessage: "Request was aborted" })]);
    const events = await runWith(plugins, collect(new LlmRequest({ model: "faux/plain", messages: [user("hi")] })));
    const last = events.at(-1)!;
    expect(last.type).toBe("error");
    if (last.type === "error") expect(last.message).toMatchObject({ stopReason: "aborted", errorMessage: "Request was aborted" });
  });

  it("ends a response that sends nothing for streamTimeout as a transient failure, and aborts the request", async () => {
    const { faux, plugins } = setup();
    let aborted = false;
    faux.setResponses([
      (_, options) =>
        new Promise((_, reject) =>
          options?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          }),
        ),
    ]);
    const events = await runWith(plugins, collect(new LlmRequest({ model: "faux/plain", messages: [user("hi")] })), { "llm.pi-ai": { streamTimeout: 0.1 } });
    events.forEach((event) => decodeEvent(event));
    const last = events.at(-1)!;
    expect(last).toMatchObject({ type: "error", failure: { kind: "transient" }, message: { stopReason: "error" } });
    expect(last.type === "error" ? last.message.errorMessage : "").toContain("stalled");
    expect(events.filter((e) => e.type === "done" || e.type === "error")).toHaveLength(1);
    expect(aborted).toBe(true);
  });

  it("asks providers to keep the prompt cache as long as configured", async () => {
    const { faux, plugins } = setup();
    const seen: (SimpleStreamOptions | undefined)[] = [];
    faux.setResponses([
      (_, options) => {
        seen.push(options);
        return fauxAssistantMessage("ok");
      },
    ]);
    await runWith(plugins, collect(new LlmRequest({ model: "faux/plain", messages: [user("hi")] })), { "llm.pi-ai": { cacheRetention: "long" } });
    expect(seen[0]?.cacheRetention).toBe("long");
  });

  it("has pi-ai ask a failing provider again itself, before a response starts, waiting the delay it names", async () => {
    const { faux, plugins } = setup();
    const seen: (SimpleStreamOptions | undefined)[] = [];
    faux.setResponses([
      (_, options) => {
        seen.push(options);
        return fauxAssistantMessage("ok");
      },
    ]);
    await runWith(plugins, collect(new LlmRequest({ model: "faux/plain", messages: [user("hi")] })));
    // pi-ai makes none unless asked, and reads no Retry-After without them.
    expect(seen[0]?.maxRetries).toBeGreaterThan(0);
  });

  it("fails with UnknownModel before starting", async () => {
    const { plugins } = setup();
    const error = await runWith(plugins, Effect.flip(collect(new LlmRequest({ model: "faux/missing", messages: [] }))));
    expect(error).toBeInstanceOf(LlmError);
    expect(error.reason).toBe("UnknownModel");
    const byRef = await runWith(plugins, Effect.flip(Effect.flatMap(Llm, (llm) => llm.model("nonsense"))));
    expect(byRef.reason).toBe("UnknownModel");
  });

  it("runs LlmRequestHook around the provider, which is asked the request as its caller made it", async () => {
    const { faux, plugins } = setup();
    let wrapped = 0;
    const timer = definePlugin({
      id: "timer",
      layer: Layer.effectDiscard(
        Effect.flatMap(PluginContext, (context) =>
          context.on(LlmRequestHook, (request, next) =>
            Effect.map(
              next(request),
              Stream.tap(() => Effect.sync(() => wrapped++)),
            ),
          ),
        ),
      ),
    });
    const contexts: string[] = [];
    faux.setResponses([
      (context) => {
        contexts.push(JSON.stringify(context.messages));
        return fauxAssistantMessage("answered");
      },
    ]);
    const events = await runWith([...plugins, timer], collect(new LlmRequest({ model: "faux/plain", messages: [user("hi")] })));
    expect(events.at(-1)).toMatchObject({ type: "done", message: { content: [{ type: "text", text: "answered" }] } });
    expect(wrapped).toBe(events.length);
    expect(contexts).toEqual([JSON.stringify([user("hi")])]);
  });

  it("refuses a request a handler of LlmRequestHook changed, naming it, and sends nothing", async () => {
    const { faux, plugins } = setup();
    const router = definePlugin({
      id: "router",
      layer: Layer.effectDiscard(
        Effect.flatMap(PluginContext, (context) => context.on(LlmRequestHook, (request, next) => next(new LlmRequest({ ...request, model: "faux/thinker" })))),
      ),
    });
    // Handing on an equal request is not a change.
    const copier = definePlugin({
      id: "copier",
      layer: Layer.effectDiscard(Effect.flatMap(PluginContext, (context) => context.on(LlmRequestHook, (request, next) => next(new LlmRequest(request))))),
    });
    let asked = 0;
    faux.setResponses([
      () => {
        asked++;
        return fauxAssistantMessage("routed");
      },
    ]);
    const error = await runWith([...plugins, copier, router], Effect.flip(collect(new LlmRequest({ model: "faux/plain", messages: [user("hi")] }))));
    expect(error).toBeInstanceOf(LlmError);
    expect(error).toMatchObject({ reason: "Hook" });
    expect(error.message).toContain("router changed the request");
    expect(asked).toBe(0);
    const events = await runWith([...plugins, copier], collect(new LlmRequest({ model: "faux/plain", messages: [user("hi")] })));
    expect(events.at(-1)).toMatchObject({ type: "done" });
    expect(asked).toBe(1);
  });

  it("tells the user to log in when a provider has no credentials", async () => {
    const { plugins } = setup({ providers: () => [] });
    const config = {
      providers: [{ id: "gateway", api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1", apiKey: { env: "GATEWAY_KEY" }, models: [{ id: "m" }] }],
    };
    const events = await runWith(plugins, collect(new LlmRequest({ model: "gateway/m", messages: [user("hi")] })), { "llm.pi-ai": config });
    events.forEach((event) => decodeEvent(event));
    expect(events.map((e) => e.type)).toEqual(["start", "error"]);
    const last = events[1]!;
    expect(last.type === "error" && last.message.errorMessage).toContain("`lemma login gateway`");
  });
});

describe("event mapper", () => {
  const model = fauxProvider().getModel();
  const provider = { id: "faux", name: "Faux" };

  it("synthesizes start and a terminal when pi-ai omits them", () => {
    const mapper = makeEventMapper(model, provider);
    expect(mapper.end().map((e) => e.type)).toEqual(["start", "error"]);
    expect(mapper.end()).toEqual([]);
  });

  it("classifies a failure, so a caller knows whether asking again can help", () => {
    const failure = (errorMessage: string, reason: "error" | "aborted" = "error") => {
      const mapper = makeEventMapper(model, provider);
      const last = mapper.push({ type: "error", reason, error: fauxAssistantMessage([], { stopReason: reason, errorMessage }) }).at(-1);
      return last?.type === "error" ? last.failure : "no error event";
    };
    expect(failure('529 {"type":"error","error":{"type":"overloaded_error"}}')).toEqual({ kind: "transient" });
    expect(failure("fetch failed")).toEqual({ kind: "transient" });
    expect(failure("429 Too Many Requests")).toEqual({ kind: "rate-limit" });
    expect(failure("Server requested 120s retry delay (max: 60s). Rate limit reached")).toEqual({ kind: "rate-limit", retryAfterMs: 120_000 });
    expect(failure("prompt is too long: 210000 tokens > 200000 maximum")).toEqual({ kind: "overflow" });
    expect(failure("401 Invalid API key")).toEqual({ kind: "fatal" });
    expect(failure("429 insufficient_quota: You exceeded your current quota")).toEqual({ kind: "fatal" });
    expect(failure("Request was aborted", "aborted")).toBeUndefined();
    // A status pi-ai would find in the text, but the request's own fault, and one that can never pass.
    expect(failure("400 invalid_request_error: request body of 5500123 bytes is too large")).toEqual({ kind: "fatal" });
    expect(failure("429 Request too large for gpt-4o on tokens per min (TPM): Limit 30000, Requested 45000")).toEqual({ kind: "fatal" });
    // A connection that failed, which pi-ai does not recognize.
    expect(failure("read ECONNRESET")).toEqual({ kind: "transient" });
    expect(failure("connect ETIMEDOUT 10.0.0.1:443")).toEqual({ kind: "transient" });
  });

  it("fails a response cut off at its limit having said nothing, its input filling the context window, as an overflow", () => {
    const usage = (input: number, output: number) => ({ ...fauxAssistantMessage([]).usage, input, output });
    const settle = (message: ReturnType<typeof fauxAssistantMessage>) =>
      makeEventMapper(model, provider).push({ type: "done", reason: "length", message }).at(-1);
    const silent = { ...fauxAssistantMessage([], { stopReason: "length" }), usage: usage(model.contextWindow, 0) };
    expect(settle(silent)).toMatchObject({ type: "error", message: { stopReason: "error" }, failure: { kind: "overflow" } });
    // An answer cut off at its output limit is still an answer.
    const cut = { ...fauxAssistantMessage("half an answer", { stopReason: "length" }), usage: usage(1000, 4096) };
    expect(settle(cut)).toMatchObject({ type: "done", message: { stopReason: "length" } });
  });

  it("maps a pending stop reason to an error", () => {
    const mapper = makeEventMapper(model, provider);
    const message = fauxAssistantMessage("x", { stopReason: "pending" });
    const [start, terminal] = mapper.push({ type: "done", reason: "stop", message });
    expect(start).toEqual({ type: "start" });
    expect(terminal).toMatchObject({ type: "error", message: { stopReason: "error" } });
    expect(mapper.finished).toBe(true);
  });
});

describe("catalog", () => {
  it("lists configured OpenAI-compatible providers, keyless ones as available", async () => {
    const { plugins } = setup({ providers: () => [] });
    const config = {
      providers: [
        {
          id: "ollama",
          name: "Ollama",
          api: "openai-completions",
          baseUrl: "http://localhost:11434/v1",
          compat: { supportsDeveloperRole: false },
          models: [{ id: "qwen3:8b", reasoning: true }],
        },
        {
          id: "keyed",
          api: "openai-responses",
          baseUrl: "https://example.test/v1",
          apiKey: { env: "KEYED_KEY" },
          models: [{ id: "big", contextWindow: 200000 }],
        },
      ],
    };
    const result = await runWith(
      plugins,
      Effect.flatMap(Llm, (llm) => Effect.all({ all: llm.models(), available: llm.models({ available: true }), providers: llm.providers })),
      { "llm.pi-ai": config },
    );

    expect(result.all.map((m) => m.ref)).toEqual(["ollama/qwen3:8b", "keyed/big"]);
    expect(result.all[0]).toMatchObject({
      name: "qwen3:8b",
      api: "openai-completions",
      reasoning: true,
      input: ["text"],
      contextWindow: 128000,
      maxTokens: 16384,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
    expect(result.all[0]!.thinkingLevels).toContain("high");
    expect(result.available.map((m) => m.ref)).toEqual(["ollama/qwen3:8b"]);
    expect(result.providers).toEqual([
      {
        id: "ollama",
        name: "Ollama",
        auth: [{ type: "api_key", name: "Ollama API key", interactive: true }],
        configured: true,
        source: "no key required",
        custom: true,
      },
      { id: "keyed", name: "keyed", auth: [{ type: "api_key", name: "keyed API key", interactive: true }], configured: false, custom: true },
    ]);
  });

  it("keeps Anthropic API keys but not its subscription OAuth", async () => {
    // Default built-ins: the plugin's real provider list.
    const llm = makeLlmPlugin({ fetch: offline, authContext: envContext({ ANTHROPIC_API_KEY: "sk-ant" }) });
    const plugins = [fakeCredentials().plugin, signInAnswers(() => Effect.succeed("")).plugin, llm];
    const providers = await runWith(
      plugins,
      Effect.flatMap(Llm, (l) => l.providers),
    );
    const anthropic = providers.find((p) => p.id === "anthropic")!;
    expect(anthropic.auth.map((a) => a.type)).toEqual(["api_key"]);
    expect(anthropic).toMatchObject({ configured: true, source: "ANTHROPIC_API_KEY" });
    // OpenAI signs in with ChatGPT itself; the legacy Codex provider is left out unless `exclude` says otherwise.
    expect(providers.find((p) => p.id === "openai")?.auth.map((a) => a.type)).toEqual(["api_key", "oauth"]);
    expect(providers.some((p) => p.id === "openai-codex")).toBe(false);
    expect(providers.find((p) => p.id === "github-copilot")?.auth.map((a) => a.type)).toContain("oauth");
  });

  it("keeps Azure credentials, model refs, and provider filters under their existing id", async () => {
    const id = "azure-openai-responses";
    const credentials = fakeCredentials({ [id]: { type: "api_key", key: "sk-existing-azure" } });
    const llm = makeLlmPlugin({ fetch: offline, authContext: envContext() });
    const plugins = [credentials.plugin, signInAnswers(() => Effect.succeed("sk-new-azure")).plugin, llm];
    const result = await runWith(
      plugins,
      Effect.flatMap(Llm, (service) =>
        Effect.gen(function* () {
          const providers = yield* service.providers;
          const available = yield* service.models({ available: true });
          const model = yield* service.model(`${id}/gpt-4o`);
          yield* service.logout(id);
          const loggedOut = yield* service.models({ available: true });
          yield* service.login(id, "api_key");
          const loggedIn = yield* service.models({ available: true });
          return { providers, available, model, loggedOut, loggedIn };
        }),
      ),
      { "llm.pi-ai": { include: [id], liveCatalogs: false } },
    );
    expect(result.providers).toMatchObject([{ id, name: "Azure OpenAI", configured: true, source: "stored credential" }]);
    expect(result.available.length).toBeGreaterThan(0);
    expect(result.available.every((model) => model.provider === id)).toBe(true);
    expect(result.model).toMatchObject({ ref: `${id}/gpt-4o`, provider: id });
    expect(result.loggedOut).toEqual([]);
    expect(result.loggedIn.map((model) => model.ref)).toEqual(result.available.map((model) => model.ref));
    expect([...credentials.store]).toEqual([[id, { type: "api_key", key: "sk-new-azure" }]]);

    const excluded = await runWith(
      plugins,
      Effect.flatMap(Llm, (service) => service.providers),
      { "llm.pi-ai": { exclude: [id], liveCatalogs: false } },
    );
    expect(excluded.some((provider) => provider.id === id || provider.id === "azure")).toBe(false);
  });

  it("reads Azure's current catalog while keeping its discovered model refs stable", async () => {
    const id = "azure-openai-responses";
    const llm = makeLlmPlugin({
      authContext: envContext(),
      fetch: async () =>
        Response.json({
          azure: { npm: "@ai-sdk/openai-compatible", models: { "gpt-4o": {}, "gpt-4o-lemma": { name: "New Azure model" } } },
        }),
    });
    const models = await runWith(
      [fakeCredentials().plugin, signInAnswers(() => Effect.succeed("sk-azure")).plugin, llm],
      Effect.gen(function* () {
        const events = yield* Events;
        const service = yield* Llm;
        const changed = yield* Effect.forkChild(Stream.runCollect(events.stream(ModelsChanged).pipe(Stream.take(1))));
        yield* Effect.yieldNow;
        yield* service.login(id, "api_key");
        yield* Fiber.join(changed);
        return yield* service.models();
      }),
      { "llm.pi-ai": { include: [id] } },
    );
    expect(models.map((model) => model.ref)).toEqual([`${id}/gpt-4o`, `${id}/gpt-4o-lemma`]);
    expect(models[1]).toMatchObject({ provider: id, name: "New Azure model" });
  });

  it("filters built-ins with include and exclude", async () => {
    const { plugins } = setup({ providers: () => [anthropicProvider(), fauxProvider({ provider: "faux" }).provider] });
    const ids = await runWith(
      plugins,
      Effect.map(
        Effect.flatMap(Llm, (l) => l.providers),
        (ps) => ps.map((p) => p.id),
      ),
      {
        "llm.pi-ai": { include: ["anthropic", "faux"], exclude: ["faux"] },
      },
    );
    expect(ids).toEqual(["anthropic"]);
  });
});

describe("classifiers", () => {
  /** A provider with only a classifier, as TypeSafe's is, keyed by `JUDGE_API_KEY`; it records what it was asked. */
  const judge = () => {
    const asked: { context: ClassifierContext; options: ClassifierOptions | undefined }[] = [];
    const provider = createProvider({
      id: "judges",
      name: "Judges",
      auth: { apiKey: envApiKeyAuth("Judges API key", ["JUDGE_API_KEY"]) },
      models: [
        {
          type: "classifier",
          id: "jev",
          name: "Jev",
          api: "judge-api",
          provider: "judges",
          baseUrl: "https://judge.test",
          input: ["text"],
          cost: { input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 32000,
        },
      ],
      classifiers: {
        "judge-api": {
          classify: async (model, context, options) => {
            asked.push({ context, options });
            return {
              api: model.api,
              provider: model.provider,
              model: model.id,
              answers: { urgent: { type: "bool", probability: 0.75 } },
              usage: {
                input: 20,
                output: 1,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 21,
                cost: { input: 0.000002, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.000002 },
              },
              stopReason: "stop",
              timestamp: 1,
            };
          },
        },
      },
    });
    return { asked, provider };
  };
  const context = {
    state: { message: "The site is down" },
    questions: { urgent: { type: "bool" as const, instructions: "Urgent?", criteria: { true: "Yes", false: "No" } } },
  };

  it("are listed apart from chat models, and available once their provider is configured", async () => {
    const { provider } = judge();
    const list = (env: Record<string, string>) =>
      runWith(
        setup({ providers: () => [provider], env }).plugins,
        Effect.flatMap(Llm, (llm) => Effect.all({ models: llm.models(), all: llm.classifiers(), available: llm.classifiers({ available: true }) })),
      );
    const keyless = await list({});
    expect(keyless.models).toEqual([]);
    expect(keyless.all).toEqual([
      {
        ref: "judges/jev",
        provider: "judges",
        id: "jev",
        name: "Jev",
        api: "judge-api",
        input: ["text"],
        contextWindow: 32000,
        cost: { input: 0.1, output: 0 },
      },
    ]);
    expect(keyless.available).toEqual([]);
    expect((await list({ JUDGE_API_KEY: "k" })).available.map((model) => model.ref)).toEqual(["judges/jev"]);
  });

  it("classify through the model's provider with its key, as Lemma, answering without pi's fields", async () => {
    const { asked, provider } = judge();
    const result = await runWith(
      setup({ providers: () => [provider], env: { JUDGE_API_KEY: "k" } }).plugins,
      Effect.flatMap(Llm, (llm) => llm.classify("judges/jev", context)),
    );
    expect(result).toEqual({
      provider: "judges",
      model: "jev",
      answers: { urgent: { type: "bool", probability: 0.75 } },
      usage: {
        input: 20,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 21,
        cost: { input: 0.000002, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.000002 },
      },
      stopReason: "stop",
    });
    expect(asked[0]!.context).toEqual(context);
    expect(asked[0]!.options).toMatchObject({ apiKey: "k", headers: { "User-Agent": `lemma (${platform()} ${release()}; ${arch()})` } });
  });

  it("include TypeSafe's Jev, which judges images in TypeSafe's form, opted into its image input", async () => {
    const sent: { url: string; headers: Record<string, string>; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: URL | string, init: RequestInit) => {
      sent.push({ url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
      return Response.json({ answers: { urgent: { type: "noul", noul: 0.9 } }, usage: { input_tokens: 30, output_tokens: 1 } });
    });
    try {
      const { providers, classifiers, result } = await runWith(
        setup({ providers: () => [typesafeProvider()], env: { TYPESAFE_API_KEY: "k" } }).plugins,
        Effect.flatMap(Llm, (llm) =>
          Effect.all({
            providers: llm.providers,
            classifiers: llm.classifiers({ available: true }),
            result: llm.classify("typesafe/jev-latest", { ...context, images: [{ type: "image", data: "aGk=", mimeType: "image/png" }] }),
          }),
        ),
      );
      expect(providers).toMatchObject([{ id: "typesafe", name: "TypeSafe", auth: [{ type: "api_key" }], configured: true }]);
      expect(classifiers).toMatchObject([{ ref: "typesafe/jev-latest", name: "Jev", input: ["text", "image"] }]);
      expect(result).toMatchObject({ answers: { urgent: { type: "bool", probability: 0.9 } }, stopReason: "stop" });
      expect(sent).toEqual([
        {
          url: "https://api.typesafe.ai/v1/systemone",
          headers: expect.objectContaining({
            authorization: "Bearer k",
            "TypeSafe-Danger-Zone-Images": "true",
            "User-Agent": `lemma (${platform()} ${release()}; ${arch()})`,
          }),
          body: {
            model: "jev-latest",
            state: ["<image-1>", context.state],
            assets: { "<image-1>": { type: "image", format: "png", data_base64: "aGk=" } },
            questions: { urgent: { ...context.questions.urgent, type: "noul" } },
          },
        },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fail an unknown ref, and a chat model's, UnknownModel before asking", async () => {
    const { asked, provider } = judge();
    const { faux, plugins } = setup();
    const errors = await runWith(
      [...plugins.slice(0, 2), makeLlmPlugin({ fetch: offline, providers: () => [provider, faux.provider], authContext: envContext({ JUDGE_API_KEY: "k" }) })],
      Effect.flatMap(Llm, (llm) => Effect.all(["judges/nope", "faux/plain"].map((ref) => Effect.flip(llm.classify(ref, context))))),
    );
    expect(errors.map((error) => error.reason)).toEqual(["UnknownModel", "UnknownModel"]);
    expect(asked).toEqual([]);
  });
});

describe("image models", () => {
  /** A provider with only an image model, keyed by `PAINT_API_KEY`; it records what it was asked. */
  const painter = () => {
    const asked: { context: unknown; options: unknown }[] = [];
    const provider = createProvider({
      id: "painters",
      name: "Painters",
      auth: { apiKey: envApiKeyAuth("Painters API key", ["PAINT_API_KEY"]) },
      models: [
        {
          type: "image",
          id: "brush",
          name: "Brush",
          api: "paint-api",
          provider: "painters",
          baseUrl: "https://paint.test",
          input: ["text", "image"],
          output: ["image"],
          cost: { input: 1, output: 30, cacheRead: 0, cacheWrite: 0 },
        },
      ],
      images: {
        "paint-api": {
          generateImages: async (model, context, options) => {
            asked.push({ context, options });
            return {
              api: model.api,
              provider: model.provider,
              model: model.id,
              output: [{ type: "image", data: "aGk=", mimeType: "image/png" }],
              responseId: "r1",
              stopReason: "stop",
              timestamp: 1,
            };
          },
        },
      },
    });
    return { asked, provider };
  };

  it("are listed, available once their provider is configured, and generate through it as Lemma, without pi's fields", async () => {
    const { asked, provider } = painter();
    const run = (env: Record<string, string>) =>
      runWith(
        setup({ providers: () => [provider], env }).plugins,
        Effect.flatMap(Llm, (llm) => Effect.all({ all: llm.imageModels(), available: llm.imageModels({ available: true }) })),
      );
    const keyless = await run({});
    expect(keyless.all).toEqual([
      {
        ref: "painters/brush",
        provider: "painters",
        id: "brush",
        name: "Brush",
        api: "paint-api",
        input: ["text", "image"],
        output: ["image"],
        cost: { input: 1, output: 30 },
      },
    ]);
    expect(keyless.available).toEqual([]);
    expect((await run({ PAINT_API_KEY: "k" })).available.map((model) => model.ref)).toEqual(["painters/brush"]);
    const context = { input: [{ type: "text" as const, text: "a fox" }] };
    const result = await runWith(
      setup({ providers: () => [provider], env: { PAINT_API_KEY: "k" } }).plugins,
      Effect.flatMap(Llm, (llm) => llm.generateImages("painters/brush", context)),
    );
    expect(result).toEqual({ provider: "painters", model: "brush", output: [{ type: "image", data: "aGk=", mimeType: "image/png" }], stopReason: "stop" });
    expect(asked[0]).toMatchObject({ context, options: { apiKey: "k", headers: { "User-Agent": `lemma (${platform()} ${release()}; ${arch()})` } } });
    const unknown = await runWith(
      setup({ providers: () => [provider], env: { PAINT_API_KEY: "k" } }).plugins,
      Effect.flatMap(Llm, (llm) => Effect.flip(llm.generateImages("painters/nope", context))),
    );
    expect(unknown.reason).toBe("UnknownModel");
  });
});

describe("model catalogs", () => {
  /** A provider whose list grows on every refresh after the first `unchanged` (the first is at startup). */
  const growing = (unchanged: number): Provider => {
    let refreshes = 0;
    const models = [{ id: "a" }];
    return {
      ...createProvider({ id: "grow", name: "Grow", auth: {}, models: [], api: openAICompletionsApi() }),
      getModels: () => models.map((entry) => ({ ...fauxProvider({ provider: "grow" }).provider.getModels()[0]!, ...entry, provider: "grow" })),
      refreshModels: async (context) => {
        if (refreshes++ < unchanged) return;
        await context.publish({ update: () => models.push({ id: `m${refreshes}` }) });
      },
    };
  };

  it("tells clients when a refresh changed the models", async () => {
    // Observing from before the llm plugin starts, so the refresh at startup cannot be missed.
    const heard = Deferred.makeUnsafe<void>();
    const listener = definePlugin({
      id: "listener",
      layer: Layer.effectDiscard(Effect.flatMap(PluginContext, (context) => context.observe(ModelsChanged, () => Deferred.succeed(heard, undefined)))),
    });
    const { plugins } = setup({ providers: () => [growing(0)] });
    const refs = await runWith(
      // Without the answerer: it requires Llm, which starts the llm plugin before the listener.
      [listener, ...plugins.filter((plugin) => plugin.id !== "sign-in-answers")],
      Effect.gen(function* () {
        const llm = yield* Llm;
        yield* Deferred.await(heard);
        return (yield* llm.models()).map((model) => model.ref);
      }),
    );
    expect(refs).toEqual(["grow/a", "grow/m1"]);
  });

  it("tells clients after a logout, once the provider's catalog has refreshed", async () => {
    const { plugins } = setup({ providers: () => [growing(1)] });
    const listed = await runWith(
      plugins,
      Effect.gen(function* () {
        const events = yield* Events;
        const llm = yield* Llm;
        yield* Effect.sleep("50 millis");
        // What a client lists on hearing of the change.
        const heard = yield* Effect.forkChild(
          Stream.runCollect(
            events.stream(ModelsChanged).pipe(
              Stream.take(1),
              Stream.mapEffect(() => llm.models()),
            ),
          ),
        );
        yield* Effect.yieldNow;
        // Logging out refreshes the provider's catalog, which grows this time.
        yield* llm.logout("grow");
        return yield* Fiber.join(heard);
      }),
    );
    expect(listed.map((models) => models.map((model) => model.ref))).toEqual([["grow/a", "grow/m2"]]);
  });
});

describe("login", () => {
  const gateway = {
    providers: [
      { id: "gateway", name: "Gateway", api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1", apiKey: { env: "GATEWAY_KEY" }, models: [{ id: "m" }] },
    ],
  };

  it("asks for an API key as its sign-in's key step, and stores it", async () => {
    const { plugins, credentials, answers } = setup({ providers: () => [] });
    const after = await runWith(
      plugins,
      Effect.gen(function* () {
        const llm = yield* Llm;
        yield* llm.login("gateway", "api_key");
        return yield* llm.providers;
      }),
      { "llm.pi-ai": gateway },
    );

    expect(answers.asked).toEqual([{ type: "key", label: "Gateway API key" }]);
    expect(credentials.store.get("gateway")).toEqual({ type: "api_key", key: "sk-test" });
    expect(after[0]).toMatchObject({ configured: true, source: "stored credential" });

    await runWith(
      plugins,
      Effect.flatMap(Llm, (l) => l.logout("gateway")),
      { "llm.pi-ai": gateway },
    );
    expect(credentials.store.has("gateway")).toBe(false);
  });

  it("reports unknown providers as UnknownProvider, and a way in one lacks as LoginFailed", async () => {
    const credentials = fakeCredentials();
    const plugins = [credentials.plugin, makeLlmPlugin({ fetch: offline, providers: () => [], authContext: envContext() })];
    const unknown = await runWith(plugins, Effect.flip(Effect.flatMap(Llm, (l) => l.login("nope", "api_key"))), { "llm.pi-ai": gateway });
    expect(unknown.reason).toBe("UnknownProvider");
    const unsupported = await runWith(plugins, Effect.flip(Effect.flatMap(Llm, (l) => l.login("gateway", "oauth"))), { "llm.pi-ai": gateway });
    expect(unsupported.reason).toBe("LoginFailed");
  });

  it("shows a flow's steps as its sign-in, names Lemma to the provider, and withdraws the paste a callback beat", async () => {
    const credentials = fakeCredentials();
    const answers = signInAnswers(() => Effect.never);
    const recorder = noticeRecorder();
    const devices: (string | undefined)[] = [];
    const agents: (string | undefined)[] = [];
    const host = fakeHost();
    const oauthProvider = createProvider({
      id: "sso",
      name: "SSO",
      auth: {
        oauth: {
          name: "SSO account",
          isSubscription: true,
          login: async (flow, options) => {
            devices.push(options?.getDeviceId?.(), options?.getDeviceId?.());
            agents.push(options?.agentName);
            flow.notify({ type: "info", message: "Read about SSO:", links: [{ url: "https://sso.test/docs" }] });
            flow.notify({ type: "device_code", userCode: "ABCD-1234", verificationUri: "https://sso.test/device", expiresInSeconds: 600 });
            flow.notify({ type: "auth_url", url: "https://sso.test/authorize" });
            flow.notify({ type: "progress", message: "Waiting for the browser..." });
            // Races a paste prompt against a callback that arrives first.
            const callback = new AbortController();
            const pasted = flow.prompt({ type: "manual_code", message: "Paste the code:", placeholder: "http://127.0.0.1:1/cb", signal: callback.signal });
            setTimeout(() => callback.abort(), 20);
            await pasted.catch(() => undefined);
            return { type: "oauth", access: "token", refresh: "refresh", expires: Date.now() + 3_600_000, email: "you@example.com" };
          },
          refresh: async (credential) => credential,
          toAuth: async (credential) => ({ apiKey: credential.access }),
        },
      },
      models: [],
      api: openAICompletionsApi(),
    });
    const plugins = [
      credentials.plugin,
      answers.plugin,
      recorder.plugin,
      host.plugin,
      makeLlmPlugin({ fetch: offline, providers: () => [oauthProvider], authContext: envContext() }),
    ];
    const info = await runWith(
      plugins,
      Effect.gen(function* () {
        const llm = yield* Llm;
        yield* llm.login("sso", "oauth");
        yield* Effect.sleep("20 millis");
        return yield* llm.providers;
      }),
    );

    const steps = answers.seen.flatMap((list) => list.filter((signIn) => signIn.provider === "sso" && signIn.ended === undefined).map((signIn) => signIn.step));
    expect(steps.filter((step, at) => JSON.stringify(step) !== JSON.stringify(steps[at - 1]))).toEqual([
      { type: "working", message: "Starting" },
      { type: "code", code: "ABCD-1234", url: "https://sso.test/device", expiresIn: 600 },
      { type: "browser", url: "https://sso.test/authorize" },
      { type: "working", message: "Waiting for the browser" },
      { type: "browser", url: "https://sso.test/authorize", paste: { placeholder: "http://127.0.0.1:1/cb" } },
      // Withdrawn when the callback won: the code is being exchanged, not the page to open again.
      { type: "working", message: "Finishing sign-in" },
    ]);
    expect(answers.asked).toEqual([{ type: "browser", url: "https://sso.test/authorize", paste: { placeholder: "http://127.0.0.1:1/cb" } }]);
    expect(answers.seen.flat().find((signIn) => signIn.info !== undefined)?.info).toEqual({
      message: "Read about SSO",
      links: [{ url: "https://sso.test/docs" }],
    });
    expect(answers.seen.flat().find((signIn) => signIn.ended !== undefined)?.ended).toEqual({ outcome: "signed-in", detail: "Signed in as you@example.com" });
    // OpenAI's consent screen names the agent: Lemma, not pi.
    expect(agents).toEqual(["Lemma"]);
    // The installation's one device ID (OpenAI's ChatGPT sign-in requires it), kept in the host's home.
    expect(devices[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(devices[1]).toBe(devices[0]);
    expect(readFileSync(join(host.home, "device-id"), "utf8").trim()).toBe(devices[0]);
    expect(credentials.store.get("sso")).toMatchObject({ type: "oauth", access: "token", email: "you@example.com" });
    expect(info[0]).toMatchObject({
      auth: [{ type: "oauth", name: "SSO account", interactive: true, subscription: true }],
      configured: true,
      source: "OAuth",
      account: "you@example.com",
    });
    // Every client hears of it once the catalog has refreshed.
    expect(recorder.notices).toEqual([{ level: "info", source: "llm.pi-ai", message: "Signed in to SSO as you@example.com" }]);
  });

  it("takes the device code without asking for a browser elsewhere, and asks the person otherwise", async () => {
    const chosen: string[] = [];
    const twoWays = createProvider({
      id: "gw",
      name: "Gateway",
      auth: {
        oauth: {
          name: "Gateway account",
          login: async (flow) => {
            chosen.push(
              await flow.prompt({
                type: "select",
                message: "Sign in to Gateway:",
                options: [
                  { id: "browser", label: "Sign in with browser" },
                  { id: "device-code", label: "Sign in with device code" },
                ],
              }),
            );
            return { type: "oauth", access: "a", refresh: "r", expires: Date.now() + 3_600_000 };
          },
          refresh: async (credential) => credential,
          toAuth: async (credential) => ({ apiKey: credential.access }),
        },
      },
      models: [],
      api: openAICompletionsApi(),
    });
    const answers = signInAnswers(() => Effect.succeed("browser"));
    const plugins = [
      fakeCredentials().plugin,
      answers.plugin,
      fakeHost().plugin,
      makeLlmPlugin({ fetch: offline, providers: () => [twoWays], authContext: envContext() }),
    ];
    await runWith(
      plugins,
      Effect.gen(function* () {
        const llm = yield* Llm;
        yield* llm.login("gw", "oauth", { browser: "elsewhere" });
        // Here may be a forwarded page, and unsaid is unknown: the person picks.
        yield* llm.login("gw", "oauth", { browser: "here" });
        yield* llm.login("gw", "oauth");
      }),
    );
    expect(chosen).toEqual(["device-code", "browser", "browser"]);
    const choice = {
      type: "choice",
      title: "Sign in to Gateway",
      options: [
        { value: "browser", label: "Sign in with browser" },
        { value: "device-code", label: "Sign in with device code" },
      ],
    };
    expect(answers.asked).toEqual([choice, choice]);
  });

  it("checks a key before storing it: one the provider refuses is asked again, saying why", async () => {
    const keys = ["sk-wrong", "sk-right"];
    const answers = signInAnswers(() => Effect.sync(() => keys.shift()!));
    const credentials = fakeCredentials();
    const asked: (string | null)[] = [];
    const check: typeof fetch = async (input, init) => {
      const url = String(input);
      if (!url.endsWith("/v1/models")) return Promise.reject(new Error("offline"));
      const key = new Headers(init?.headers).get("authorization");
      asked.push(key);
      return key === "Bearer sk-right"
        ? Response.json({ data: [{ id: "m" }, { id: "n" }] })
        : Response.json({ error: { message: "Incorrect API key provided" } }, { status: 401 });
    };
    const plugins = [credentials.plugin, answers.plugin, fakeHost().plugin, makeLlmPlugin({ fetch: check, providers: () => [], authContext: envContext() })];
    await runWith(
      plugins,
      Effect.flatMap(Llm, (llm) => llm.login("gateway", "api_key")),
      { "llm.pi-ai": { providers: [{ ...gateway.providers[0], baseUrl: "http://gateway.test/v1" }], liveCatalogs: false } },
    );
    // Each key, then the list asked without one: a public list says nothing of a key.
    expect(asked).toEqual(["Bearer sk-wrong", null, "Bearer sk-right", null]);
    expect(answers.asked).toEqual([
      { type: "key", label: "Gateway API key" },
      { type: "key", label: "Gateway API key", problem: "Gateway refused this key (401: Incorrect API key provided)" },
    ]);
    expect(credentials.store.get("gateway")).toEqual({ type: "api_key", key: "sk-right" });
    expect(answers.seen.flat().find((signIn) => signIn.ended !== undefined)?.ended).toEqual({ outcome: "signed-in", detail: "The key works: 2 models listed" });
  });
});

describe("login's end", () => {
  const ssoProvider = (login: () => Promise<Credential>, refresh: (credential: Credential) => Promise<Credential> = async (credential) => credential) =>
    createProvider({
      id: "sso",
      name: "SSO",
      auth: {
        oauth: {
          name: "SSO account",
          login: async () => (await login()) as never,
          refresh: async (credential) => (await refresh(credential)) as never,
          toAuth: async (credential) => ({ apiKey: credential.access }),
        },
      },
      models: [
        {
          id: "m",
          name: "M",
          api: "openai-completions",
          provider: "sso",
          baseUrl: "http://127.0.0.1:9/v1",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 1000,
          maxTokens: 100,
        },
      ],
      api: openAICompletionsApi(),
    });

  it("lists a failed login as failed, with the provider's message", async () => {
    const credentials = fakeCredentials();
    const answers = signInAnswers(() => Effect.never);
    const recorder = noticeRecorder();
    const plugins = [
      credentials.plugin,
      answers.plugin,
      recorder.plugin,
      fakeHost().plugin,
      makeLlmPlugin({ fetch: offline, providers: () => [ssoProvider(() => Promise.reject(new Error("denied")))], authContext: envContext() }),
    ];
    const [failure, ended] = await runWith(
      plugins,
      Effect.gen(function* () {
        const llm = yield* Llm;
        const failure = yield* Effect.flip(llm.login("sso", "oauth"));
        // Listed ended for a few seconds after, so every client can say so.
        const listed = yield* Stream.runHead(Stream.filter(llm.signIns, (list) => list.some((signIn) => signIn.ended !== undefined)));
        return [failure, Option.getOrThrow(listed)[0]?.ended] as const;
      }),
    );
    expect(failure.reason).toBe("LoginFailed");
    expect(ended).toEqual({ outcome: "failed", message: "SSO login failed: denied" });
    expect(recorder.notices).toEqual([]);
  });

  it("returns once the credential is stored, without waiting on the catalog refresh a cancel could interrupt", async () => {
    const credentials = fakeCredentials();
    // models.dev never answers: the refresh after the login waits on it.
    const hanging = (() => new Promise<Response>(() => {})) as typeof fetch;
    const plugins = [
      credentials.plugin,
      fakeHost().plugin,
      makeLlmPlugin({
        fetch: hanging,
        providers: () => [ssoProvider(async () => ({ type: "oauth", access: "token", refresh: "r", expires: Date.now() + 3_600_000 }))],
        authContext: envContext(),
      }),
    ];
    await runWith(
      plugins,
      Effect.flatMap(Llm, (llm) => llm.login("sso", "oauth").pipe(Effect.timeout("2 seconds"))),
    );
    expect(credentials.store.get("sso")).toMatchObject({ type: "oauth", access: "token" });
  });

  it("says a sign-in expired when the provider refuses to refresh it, until a new sign-in", async () => {
    const credentials = fakeCredentials({ sso: { type: "oauth", access: "old", refresh: "spent", expires: 0 } });
    const refused = () => Promise.reject(new Error('SSO token request failed (400): {"error":"invalid_grant"}'));
    const plugins = [
      credentials.plugin,
      fakeHost().plugin,
      makeLlmPlugin({
        fetch: offline,
        providers: () => [ssoProvider(async () => ({ type: "oauth", access: "new", refresh: "r", expires: Date.now() + 3_600_000 }), refused)],
        authContext: envContext(),
      }),
    ];
    const result = await runWith(
      plugins,
      Effect.gen(function* () {
        const llm = yield* Llm;
        const before = (yield* llm.providers)[0];
        const events = Array.from(yield* Stream.runCollect(llm.stream(new LlmRequest({ model: "sso/m", messages: [user("hi")] }))));
        const expired = (yield* llm.providers)[0];
        yield* llm.login("sso", "oauth");
        return { before, last: events.at(-1), expired, after: (yield* llm.providers)[0] };
      }),
      { "llm.pi-ai": { liveCatalogs: false } },
    );
    expect(result.before).toMatchObject({ configured: true, source: "OAuth" });
    expect(result.before).not.toHaveProperty("expired");
    expect(result.last).toMatchObject({ type: "error" });
    expect(result.expired).toMatchObject({ configured: true, source: "OAuth", expired: expect.stringContaining("invalid_grant") });
    expect(result.after).not.toHaveProperty("expired");
  });
});

describe("credential store adapter", () => {
  it("round-trips through the Credentials capability", async () => {
    const { service, store } = fakeCredentials();
    const adapter = credentialStore(service, runner(Context.empty()));
    const oauth: Credential = { type: "oauth", access: "a", refresh: "r", expires: 1, extra: "kept" };

    expect(await adapter.modify("x", async (current) => (current === undefined ? { ...oauth } : undefined) as never)).toEqual(oauth);
    expect(await adapter.modify("x", async () => undefined)).toEqual(oauth);
    expect(await adapter.read("x")).toEqual(oauth);
    expect(await adapter.list()).toEqual([{ providerId: "x", type: "oauth" }]);
    const failure = new Error("refresh failed");
    await expect(
      adapter.modify("x", async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(store.get("x")).toEqual(oauth);
    await adapter.delete("x");
    expect(await adapter.read("x")).toBeUndefined();
  });
});

describe("custom providers", () => {
  it("adds, relabels, and removes the user's providers through its own config", async () => {
    const host = fakeHost();
    const { plugins } = setup({ providers: () => [] });
    const gateway = { providers: [{ id: "my-gateway", name: "My Gateway", api: "openai-completions", baseUrl: "http://localhost:1", models: [{ id: "m" }] }] };
    const [added, bad, missing] = await runWith(
      [...plugins, host.plugin],
      Effect.gen(function* () {
        const llm = yield* Llm;
        const added = yield* llm.addCustom({
          name: "My Gateway",
          api: "openai-completions",
          baseUrl: "http://example.test/v1/",
          models: ["a", "b", "a"],
          key: true,
        });
        const bad = yield* Effect.flip(llm.addCustom({ name: "X", api: "carrier-pigeon", baseUrl: "http://x", models: ["m"] }));
        // Only the table's own keys are wire APIs.
        const inherited = yield* Effect.flip(llm.addCustom({ name: "X", api: "toString", baseUrl: "http://x", models: ["m"] }));
        expect(inherited).toMatchObject({ reason: "InvalidProvider" });
        yield* llm.setLogo("my-gateway", "<svg/>");
        yield* llm.removeCustom("my-gateway");
        const missing = yield* Effect.flip(llm.removeCustom("never-added"));
        return [added, bad, missing] as const;
      }),
      { "llm.pi-ai": gateway },
    );
    // Its id avoids the one already taken; the key is asked for at login or read from the environment.
    expect(added).toBe("my-gateway-2");
    expect(bad).toMatchObject({ reason: "InvalidProvider" });
    expect(missing).toMatchObject({ reason: "UnknownProvider" });
    expect(host.saved).toEqual([
      {
        "llm.pi-ai": {
          add: {
            providers: [
              {
                id: "my-gateway-2",
                name: "My Gateway",
                api: "openai-completions",
                baseUrl: "http://example.test/v1",
                models: [{ id: "a" }, { id: "b" }],
                apiKey: { env: "MY_GATEWAY_2_API_KEY" },
              },
            ],
          },
        },
      },
      { "llm.pi-ai": { add: { providers: [{ ...gateway.providers[0], logo: "<svg/>" }] } } },
      { "llm.pi-ai": { remove: { providers: ["my-gateway"] } } },
    ]);
    // A saved logo is how clients show the provider.
    const listed = await runWith(
      [...plugins, host.plugin],
      Effect.flatMap(Llm, (llm) => llm.providers),
      { "llm.pi-ai": { providers: [{ ...gateway.providers[0], logo: "<svg/>" }] } },
    );
    expect(listed.find((provider) => provider.id === "my-gateway")).toMatchObject({ custom: true, logo: "<svg/>" });
    expect(host.scopes).toEqual([undefined, undefined, undefined]);
  });

  it("forgets the key stored for a provider it removes, so a later one of the same name starts without it", async () => {
    const host = fakeHost();
    const { plugins, credentials } = setup({ providers: () => [] });
    credentials.store.set("my-gateway", { type: "api_key", key: "sk-gateway" });
    credentials.store.set("other", { type: "api_key", key: "sk-other" });
    const gateway = { providers: [{ id: "my-gateway", name: "My Gateway", api: "openai-completions", baseUrl: "http://localhost:1", models: [{ id: "m" }] }] };
    await runWith(
      [...plugins, host.plugin],
      Effect.flatMap(Llm, (llm) => llm.removeCustom("my-gateway")),
      { "llm.pi-ai": gateway },
    );
    expect(credentials.store.has("my-gateway")).toBe(false);
    expect(credentials.store.has("other")).toBe(true);
    expect(host.saved).toEqual([{ "llm.pi-ai": { remove: { providers: ["my-gateway"] } } }]);
  });

  it("keeps a provider whose key it could not forget", async () => {
    const host = fakeHost();
    const { plugins, credentials } = setup({ providers: () => [] });
    credentials.store.set("my-gateway", { type: "api_key", key: "sk-gateway" });
    const failing = { ...credentials.service, remove: () => Effect.fail(new CredentialError({ reason: "Locked", message: "The store is locked" })) };
    const gateway = { providers: [{ id: "my-gateway", name: "My Gateway", api: "openai-completions", baseUrl: "http://localhost:1", models: [{ id: "m" }] }] };
    const failed = await runWith(
      [definePlugin({ id: "credentials", provides: [Credentials], layer: Layer.succeed(Credentials, failing) }), ...plugins.slice(1), host.plugin],
      Effect.flip(Effect.flatMap(Llm, (llm) => llm.removeCustom("my-gateway"))),
      { "llm.pi-ai": gateway },
    );
    expect(failed).toMatchObject({ provider: "my-gateway", message: expect.stringContaining("The store is locked") });
    expect(host.saved).toEqual([]);
  });

  it("saves the user's providers in the config file its config comes from", async () => {
    const host = fakeHost({ configScope: "project" });
    const { plugins } = setup({ providers: () => [] });
    await runWith(
      [...plugins, host.plugin],
      Effect.flatMap(Llm, (llm) => llm.addCustom({ name: "Local", api: "openai-completions", baseUrl: "http://localhost:1", models: ["m"] })),
    );
    expect(host.scopes).toEqual(["project"]);
  });
});

describe("providers plugins add", () => {
  it("serves one while its plugin adds it, attributed to that plugin, and leaves out one it cannot serve", async () => {
    const { plugins } = setup({ providers: () => [] });
    let captured: Context.Service.Shape<typeof PluginContext> | undefined;
    const gateway = definePlugin({
      id: "gateway",
      layer: Layer.effectDiscard(
        Effect.map(PluginContext, (context) => {
          captured = context;
        }),
      ),
    });
    const [listed, models, after] = await runWith(
      [...plugins, gateway],
      Effect.gen(function* () {
        const llm = yield* Llm;
        const events = yield* Events;
        // The provider list changing: clients hear of it.
        const changed = Effect.forkChild(Stream.runHead(events.stream(ModelsChanged)));
        const added = yield* changed;
        yield* Effect.yieldNow;
        const remove = yield* captured!.add(Providers, {
          id: "corp",
          name: "Corp Gateway",
          api: "openai-completions",
          baseUrl: "http://localhost:1/v1",
          models: [{ id: "big", name: "Big", contextWindow: 200_000 }],
        });
        // A protocol it does not know: left out, with a warning.
        yield* captured!.add(Providers, { id: "pigeon", api: "carrier-pigeon", baseUrl: "http://x", models: [] });
        yield* Fiber.join(added);
        const listed = yield* llm.providers;
        const models = yield* llm.models();
        const removed = yield* changed;
        yield* Effect.yieldNow;
        yield* remove;
        yield* Fiber.join(removed);
        return [listed, models, yield* llm.providers] as const;
      }),
    );
    expect(listed.find((provider) => provider.id === "corp")).toMatchObject({ name: "Corp Gateway", from: "gateway" });
    expect(models.find((model) => model.ref === "corp/big")).toMatchObject({ name: "Big", contextWindow: 200_000 });
    expect(listed.some((provider) => provider.id === "pigeon")).toBe(false);
    expect(after.some((provider) => provider.id === "corp")).toBe(false);
  });

  it("refuses what is not a provider, failing the plugin adding it", async () => {
    const { plugins } = setup({ providers: () => [] });
    const broken = definePlugin({
      id: "broken",
      layer: Layer.effectDiscard(Effect.flatMap(PluginContext, (owner) => owner.add(Providers, { id: "a/b", api: "x" } as never))),
    });
    const exit = await Effect.runPromiseExit(Effect.scoped(makeCore([...plugins, fakeHost().plugin, broken])));
    expect(JSON.stringify(exit)).toContain("Not a provider");
  });
});

describe("deviceId", () => {
  it("makes the installation's ID once and keeps it, replacing a file that holds no ID", () => {
    const home = mkdtempSync(join(tmpdir(), "lemma-device-"));
    const id = deviceId(home);
    expect(deviceId(home)).toBe(id);
    writeFileSync(join(home, "device-id"), "not an id\n");
    const replaced = deviceId(home);
    expect(replaced).not.toBe(id);
    expect(deviceId(home)).toBe(replaced);
  });
});

describe("identity", () => {
  it("tells how the provider answered, and passes on what it was told to", async () => {
    const received: { body?: unknown } = {};
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += String(chunk)));
      request.on("end", () => {
        received.body = JSON.parse(body);
        const chunk = (delta: object, finish: string | null) =>
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        response.writeHead(200, { "content-type": "text/event-stream", "x-request-id": "req-7" });
        response.end(`${chunk({ role: "assistant", content: "hi" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const providers = [{ id: "local", api: "openai-completions", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: { value: "sk-test" }, models: [{ id: "m" }] }];
    const { plugins } = setup({ providers: () => [] });
    try {
      const events = await runWith(
        plugins,
        collect(new LlmRequest({ model: "local/m", messages: [user("hi")], sessionId: "s1", providerOptions: { temperature: 0.2 } })),
        { "llm.pi-ai": { providers } },
      );
      expect(received).toMatchObject({ body: { temperature: 0.2 } });
      expect([...events].find((event) => event.type === "provider")).toEqual({ type: "provider", status: 200, requestId: "req-7" });
    } finally {
      server.close();
    }
  });

  it("sends the model's own headers, and tells no answer for a request the provider refused", async () => {
    const received: { team?: string | undefined } = {};
    const server = createServer((request, response) => {
      received.team = request.headers["x-team"] as string | undefined;
      response.writeHead(401, { "content-type": "application/json" }).end('{"error":{"message":"bad key"}}');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const providers = [
      {
        id: "local",
        api: "openai-completions",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: { value: "sk-test" },
        headers: { "X-Team": "agents" },
        models: [{ id: "m" }],
      },
    ];
    const { plugins } = setup({ providers: () => [] });
    try {
      const events = [...(await runWith(plugins, collect(new LlmRequest({ model: "local/m", messages: [user("hi")] })), { "llm.pi-ai": { providers } }))];
      expect(received.team).toBe("agents");
      expect(events.some((event) => event.type === "provider")).toBe(false);
      expect(events.at(-1)?.type).toBe("error");
    } finally {
      server.close();
    }
  });

  it("names Lemma, not pi, on every wire API, unless a model sends its own User-Agent", async () => {
    const agents: Record<string, string | undefined> = {};
    const server = createServer((request, response) => {
      agents[new URL(request.url ?? "", "http://x").pathname] = request.headers["user-agent"];
      response.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"recorded"}}');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const provider = (id: string, api: string, headers?: Record<string, string>) => ({
      id,
      api,
      baseUrl: `http://127.0.0.1:${port}/${id}`,
      apiKey: { value: "sk-test" },
      ...(headers === undefined ? {} : { headers }),
      models: [{ id: "m" }],
    });
    const providers = [
      provider("completions", "openai-completions"),
      provider("responses", "openai-responses"),
      provider("anthropic", "anthropic-messages"),
      provider("copilot", "openai-completions", { "User-Agent": "GitHubCopilotChat/0.35.0" }),
    ];
    const { plugins } = setup({ providers: () => [] });
    try {
      await runWith(
        plugins,
        Effect.forEach(providers, ({ id }) => collect(new LlmRequest({ model: `${id}/m`, messages: [user("hi")] }))),
        { "llm.pi-ai": { providers } },
      );
    } finally {
      server.close();
    }

    const lemma = `lemma (${platform()} ${release()}; ${arch()})`;
    expect(agents).toEqual({
      "/completions/chat/completions": lemma,
      "/responses/responses": lemma,
      "/anthropic/v1/messages": lemma,
      "/copilot/chat/completions": "GitHubCopilotChat/0.35.0",
    });
  });
});
