import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";
import { connect as connectTcp, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants, createGunzip, gunzipSync, gzipSync, inflateRawSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { Deferred, Duration, Effect, Exit, Fiber, Layer, Option, Queue, Schema, Scope, Stream } from "effect";
import { Channels, HOST_PROTOCOL, Inspectors, Interaction, InteractionError, InteractionOrigin, serveChannel } from "@lemma/contracts";
import { Commands } from "@lemma/commands";
import type { CommandInfo } from "@lemma/commands";
import { readDiscovery } from "@lemma/contracts/discovery";
import { Admitted, definePlugin, PluginContext } from "@lemma/core";
import { runtimeCapabilities } from "../../../../packages/host/src/runtime.ts";
import transport from "../src/index.ts";
import { loadToken } from "../src/token.ts";
import { connect, failure, hostError, subscribe, waitFor, withHost } from "./harness.ts";
import type { HostEvent } from "./harness.ts";

const interactionError = (exit: Exit.Exit<unknown, unknown>): InteractionError => {
  const error = failure(exit);
  if (error instanceof InteractionError) return error;
  throw new Error(`Expected an InteractionError, got ${String(exit)}`);
};

/** A request with exactly `headers`, and its response's body as it crossed: `fetch` would offer encodings and decode them. */
const rawGet = (url: string, path: string, headers: OutgoingHttpHeaders, method = "GET", body?: string) =>
  new Promise<{ readonly status: number; readonly headers: IncomingHttpHeaders; readonly body: Buffer }>((resolve, reject) => {
    const request = httpRequest(`${url}${path}`, { method, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks) }));
      response.on("error", reject);
    });
    request.on("error", reject);
    request.end(body);
  });

describe("transport", () => {
  test("requires the token on /rpc and /api, by header or query", () =>
    withHost((host) =>
      Effect.gen(function* () {
        const get = (path: string, init?: RequestInit) => Effect.promise(() => fetch(`${host.url}${path}`, init));
        expect((yield* get("/api/health")).status).toBe(401);
        expect((yield* get("/api/health?token=nope")).status).toBe(401);
        expect((yield* get("/rpc/http", { method: "POST", body: "" })).status).toBe(401);
        const byHeader = yield* get("/api/health", { headers: { authorization: `Bearer ${host.token}` } });
        expect(byHeader.status).toBe(200);
        expect(yield* Effect.promise(() => byHeader.json())).toEqual({ ok: true, version: "0.1.0", protocol: HOST_PROTOCOL });
        expect((yield* get(`/api/health?token=${encodeURIComponent(host.token)}`)).status).toBe(200);
        // Without staticDir there is no web app, but no token is asked for either.
        expect((yield* get("/")).status).toBe(404);

        const client = yield* host.connect("http", "wrong");
        const exit = yield* Effect.exit(client["Host.Info"]());
        expect(Option.getOrUndefined(Exit.findErrorOption(exit))?._tag).toBe("RpcClientError");

        // The WebSocket upgrade itself is refused; the RPC client would only keep retrying.
        const socket = (token: string) =>
          Effect.callback<"open" | "refused">((resume) => {
            const ws = new WebSocket(`${host.url.replace(/^http/, "ws")}/rpc?token=${encodeURIComponent(token)}`);
            ws.onopen = () => {
              ws.close();
              resume(Effect.succeed("open"));
            };
            ws.onerror = () => resume(Effect.succeed("refused"));
          });
        expect(yield* socket("wrong")).toBe("refused");
        expect(yield* socket(host.token)).toBe("open");
      }),
    ));

  test("serves a package's own modules beside its web half, TypeScript with its types stripped, and nothing outside it", () =>
    withHost((host) =>
      Effect.gen(function* () {
        const dir = join(host.home, "plugins");
        yield* Effect.promise(() => mkdir(join(dir, "board", "node_modules", "dep"), { recursive: true }));
        yield* Effect.promise(() => writeFile(join(dir, "board", "web.ts"), 'import { title } from "./model.ts";\nexport default (api: unknown) => title;'));
        yield* Effect.promise(() => writeFile(join(dir, "board", "model.ts"), 'export const title: string = "Board";'));
        yield* Effect.promise(() => writeFile(join(dir, "board", "node_modules", "dep", "index.js"), "secret"));
        yield* Effect.promise(() => writeFile(join(dir, "board", "data.json"), "{}"));
        yield* Effect.promise(() => mkdir(join(dir, "board", ".cache"), { recursive: true }));
        yield* Effect.promise(() => writeFile(join(dir, "board", ".cache", "built.js"), "hidden"));
        host.holder.web = {
          ...host.holder.web,
          files: [{ name: "board/web.ts", source: "user", kind: "script", path: join(dir, "board", "web.ts"), url: "/api/web/user@abc/board/web.ts" }],
        };
        const get = (path: string) => Effect.promise(() => fetch(`${host.url}/api/web/t/${encodeURIComponent(host.token)}${path}`));
        const web = yield* get("/user@abc/board/web.ts");
        expect(web.headers.get("content-type")).toMatch(/javascript/);
        expect(yield* Effect.promise(() => web.text())).not.toContain(": unknown");
        const model = yield* get("/user@abc/board/model.ts");
        expect(model.status).toBe(200);
        expect(yield* Effect.promise(() => model.text())).toMatch(/export const title\s*=\s*"Board";/);
        expect((yield* get("/user@abc/board/node_modules/dep/index.js")).status).toBe(404);
        expect((yield* get("/user@abc/board/data.json")).status).toBe(404);
        // Nor what is hidden, which its version does not follow.
        expect((yield* get("/user@abc/board/.cache/built.js")).status).toBe(404);
        expect((yield* get("/user@abc/other/web.js")).status).toBe(404);
        expect((yield* get("/user@abc/board/..%2F..%2Fconfig.jsonc")).status).toBe(404);
      }),
    ));

  test("serves listed web halves with the token, a package's too, and tells clients when a row changes", () =>
    withHost((host) =>
      Effect.gen(function* () {
        const dir = join(host.home, "plugins");
        yield* Effect.promise(() => mkdir(join(dir, "ticker"), { recursive: true }));
        yield* Effect.promise(() => writeFile(join(dir, "panel.js"), "export default () => [];"));
        yield* Effect.promise(() => writeFile(join(dir, "ticker", "web.js"), "export default () => [];"));
        yield* Effect.promise(() => writeFile(join(dir, "secret.js"), "unlisted"));
        host.holder.web = {
          ...host.holder.web,
          files: [
            { name: "panel.js", source: "user", kind: "script", path: join(dir, "panel.js"), url: "/api/web/user@1/panel.js" },
            { name: "ticker/web.js", source: "user", kind: "script", path: join(dir, "ticker", "web.js"), url: "/api/web/user@1/ticker/web.js" },
          ],
        };
        const get = (path: string) => Effect.promise(() => fetch(`${host.url}${path}`));
        const token = `token=${encodeURIComponent(host.token)}`;
        expect((yield* get("/api/web/user@1/panel.js")).status).toBe(401);
        const served = yield* get(`/api/web/user@1/panel.js?${token}`);
        expect(served.status).toBe(200);
        expect(served.headers.get("content-type")).toMatch(/javascript/);
        expect(yield* Effect.promise(() => served.text())).toBe("export default () => [];");
        // The token in the path, as the web app writes it, so a relative import carries it.
        const inPath = `/api/web/t/${encodeURIComponent(host.token)}`;
        expect((yield* get(`${inPath}/user@1/ticker/web.js`)).status).toBe(200);
        expect((yield* get(`/api/web/t/wrong/user@1/ticker/web.js`)).status).toBe(401);
        // Only listed files are served, whatever else is in the directory.
        expect((yield* get(`/api/web/user@1/secret.js?${token}`)).status).toBe(404);
        expect((yield* get(`/api/web/user@1/..%2Fconfig.jsonc?${token}`)).status).toBe(404);

        const client = yield* host.connect("websocket");
        const events = yield* subscribe(client);
        expect((yield* client["Web.Composition"]()).files.map((file) => file.name)).toEqual(["panel.js", "ticker/web.js"]);
        // A row for a web half is written as any other; web apps hear it.
        yield* client["Host.Configure"]({ plugins: { composer: { enabled: false } } });
        expect((yield* client["Web.Composition"]()).plugins).toEqual({ composer: { enabled: false } });
        const [changed] = (yield* waitFor(events, (event) => event.type === "web-changed")).slice(-1);
        expect(changed?.type === "web-changed" && changed.web.plugins).toEqual({ composer: { enabled: false } });
      }),
    ));

  test(
    "serves the host's control over WebSocket: its info, its plugins, restarts, reloads, and config changes",
    () =>
      withHost((host) =>
        Effect.gen(function* () {
          const client = yield* host.connect("websocket");
          const events = yield* subscribe(client);
          expect(yield* client["Host.Info"]()).toEqual({
            version: "0.1.0",
            cwd: "/work",
            home: host.home,
            composition: { id: "c0ffee", plugins: [{ id: "transport.server", version: "0.1.0" }] },
            runtime: ["lemma/Paths", "lemma/HostControl"],
            // Its process, as `HostControl.process` says: what `lemma status` shows.
            pid: process.pid,
            startedAt: 0,
          });
          const plugins = yield* client["Host.Plugins"]();
          // It requires the runtime only: each domain serves its own calls as channels, so none restarts it.
          expect(plugins.find((plugin) => plugin.id === "transport.server")).toEqual({
            id: "transport.server",
            version: "0.1.0",
            source: "bundled",
            enabled: true,
            state: "active",
            provides: [],
            requires: ["lemma/Paths", "lemma/HostControl"],
          });
          yield* client["Host.RestartPlugin"]({ pluginId: "greeter" });
          yield* client["Host.RestartPlugin"]({ pluginId: "greeter", force: true });
          expect(host.holder.restarted).toEqual(["greeter", "greeter!"]);
          const [changed] = (yield* waitFor(events, (event) => event.type === "plugins-changed")).slice(-1);
          expect(changed?.type === "plugins-changed" && changed.plugins.some((plugin) => plugin.id === "greeter")).toBe(true);
          const unknown = hostError(yield* Effect.exit(client["Host.RestartPlugin"]({ pluginId: "nope" })));
          expect(unknown.code).toBe("ReloadError");
          expect(unknown.subject).toBe("nope");
          expect(unknown.message).toContain('error [nope]: No plugin "nope" (Check the id)');
          expect(yield* client["Host.Reload"]()).toEqual({ started: ["x"], restarted: [], stopped: [] });

          // Configure writes rows and reports the change; a disabled plugin stays in the list as "disabled".
          expect(yield* client["Host.Configure"]({ plugins: { greeter: { enabled: false } }, scope: "project" })).toEqual({
            started: [],
            restarted: [],
            stopped: ["greeter"],
          });
          expect(host.holder.off).toEqual({ greeter: "project" });
          const afterConfigure = yield* client["Host.Plugins"]();
          expect(afterConfigure.find((plugin) => plugin.id === "greeter")).toMatchObject({ enabled: false, state: "disabled", scope: "project" });
          const pinnedOff = hostError(yield* Effect.exit(client["Host.Configure"]({ plugins: { "transport.server": { enabled: false } } })));
          expect(pinnedOff).toMatchObject({ code: "ReloadError", subject: "transport.server" });
        }),
      ),
    30_000,
  );

  test.each(["websocket", "http"] as const)(
    "a change a request asks for that restarts the transport applies once the reply has reached the client (%s)",
    (kind) =>
      withHost((host) =>
        Effect.gen(function* () {
          const scope = yield* Effect.scope;
          // A stream open meanwhile holds nothing: the restart does not wait for its client to close it.
          yield* subscribe(yield* host.connect("websocket"));
          const client = yield* host.connect(kind);
          const restarted = yield* Deferred.make<void>();
          // As the host's `deferral` and `applyLater`: the reload restarts the transport, so it waits for the transport's
          // work asking for it, the request, to end, and restarts it then, cutting off every connection.
          host.holder.reload = Effect.gen(function* () {
            const work = (yield* Admitted).find((entry) => entry.pluginId === "transport.server");
            if (work === undefined) return yield* Effect.die(new Error("The request is not the transport's work"));
            const restart = Effect.andThen(Effect.orDie(host.core.restart("transport.server", { force: true })), Deferred.succeed(restarted, undefined));
            yield* Effect.forkIn(Effect.andThen(work.ended, restart), scope);
            return { started: [], restarted: [], stopped: [], unchanged: [], failed: [], interrupted: 0, faults: [], deferred: true };
          });
          expect(yield* client["Host.Reload"]()).toEqual({ started: [], restarted: [], stopped: [], deferred: true });
          yield* Deferred.await(restarted);
          // The new instance serves, on a port of its own.
          const found = yield* readDiscovery(host.home);
          expect(found?.url).not.toBe(host.url);
          const again = yield* connect(found!.url, host.token, kind);
          expect((yield* again["Host.Info"]()).version).toBe("0.1.0");
        }),
      ),
    30_000,
  );

  test("requires only what the host provides itself", () => {
    const runtime = new Set(runtimeCapabilities.map((tag) => tag.key));
    expect(transport.requires.map((tag) => tag.key).filter((key) => !runtime.has(key))).toEqual([]);
  });

  test("lists host plugins' inspectors and serves their snapshots; a failing one is an error, not a crash", () => {
    // Adds inspectors without requiring anything: a registry contribution, as any plugin may make.
    const inspected = definePlugin({
      id: "inspected",
      layer: Layer.effectDiscard(
        Effect.flatMap(PluginContext, (owner) =>
          Effect.all([
            owner.add(Inspectors, { id: "inspected.state", title: "State", snapshot: Effect.succeed([{ key: "a", value: 1 }]) }),
            owner.add(Inspectors, { id: "inspected.broken", title: "Broken", snapshot: Effect.die(new Error("no state here")) }),
            // A count kept as a BigInt, which JSON cannot carry.
            owner.add(Inspectors, { id: "inspected.big", title: "Big", snapshot: () => [{ count: 1n }] }),
            owner.add(Inspectors, { id: "inspected.nothing", title: "Nothing", snapshot: () => undefined }),
          ]),
        ).pipe(Effect.orDie),
      ),
    });
    return withHost(
      (host) =>
        Effect.gen(function* () {
          const client = yield* host.connect("websocket");
          const listed = yield* client["Host.Inspectors"]();
          expect(listed).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ id: "commands.registered", title: "Commands", source: "commands.registry" }),
              { id: "inspected.state", title: "State", source: "inspected" },
            ]),
          );
          expect(yield* client["Host.Inspect"]({ id: "inspected.state" })).toEqual([{ key: "a", value: 1 }]);
          expect(yield* client["Host.Inspect"]({ id: "commands.registered" })).toEqual(
            expect.arrayContaining([expect.objectContaining({ id: "test.greet", plugin: "greeter" })]),
          );
          expect(hostError(yield* Effect.exit(client["Host.Inspect"]({ id: "inspected.broken" })))).toMatchObject({ code: "Failed", message: "no state here" });
          expect(hostError(yield* Effect.exit(client["Host.Inspect"]({ id: "nothing" })))).toMatchObject({ code: "NotFound" });
          // A snapshot JSON cannot carry fails its own request, never the connection: the subscription goes on.
          const events = yield* Effect.forkChild(Stream.runDrain(client["Host.Events"]({ answers: true })));
          expect(hostError(yield* Effect.exit(client["Host.Inspect"]({ id: "inspected.big" })))).toMatchObject({
            code: "Failed",
            subject: "inspected.big",
            message: expect.stringContaining("Expected JSON value"),
          });
          // One with nothing to show is no value.
          expect(yield* client["Host.Inspect"]({ id: "inspected.nothing" })).toBeNull();
          // The transport is still serving.
          expect((yield* client["Host.Info"]()).version).toBeDefined();
          expect(events.pollUnsafe()).toBeUndefined();
        }),
      {},
      undefined,
      [inspected],
    );
  }, 30_000);

  test(
    "serves the same surface over streaming HTTP",
    () =>
      withHost((host) =>
        Effect.gen(function* () {
          const client = yield* host.connect("http");
          const events = yield* subscribe(client);
          expect((yield* client["Host.Info"]()).cwd).toBe("/work");
          yield* client["Host.Configure"]({ plugins: { composer: { enabled: false } } });
          yield* waitFor(events, (event) => event.type === "web-changed");
          expect(yield* client["Channel.Call"]({ id: "commands.list" })).toEqual([{ id: "test.greet", title: "Greet…", category: "Test", source: "greeter" }]);
          expect(hostError(yield* Effect.exit(client["Host.Inspect"]({ id: "missing" })))).toMatchObject({ code: "NotFound" });
        }),
      ),
    30_000,
  );

  test(
    "routes interactions to subscribed clients",
    () =>
      withHost((host) =>
        Effect.gen(function* () {
          const client = yield* host.connect("websocket");
          const events = yield* subscribe(client);
          const interaction = yield* host.core.run(Interaction);

          const confirm = yield* Effect.forkChild(host.core.run(interaction.confirm("Proceed?", "details")));
          const [request] = (yield* waitFor(events, (event) => event.type === "interaction")).slice(-1);
          expect(request).toEqual({ type: "interaction", request: { type: "confirm", id: "i1", title: "Proceed?", detail: "details" } });
          // A client that was not listening when it was asked can still read it.
          expect(yield* client["Interaction.List"]()).toEqual([{ type: "confirm", id: "i1", title: "Proceed?", detail: "details" }]);

          expect(hostError(yield* Effect.exit(client["Interaction.Answer"]({ id: "i1", answer: { type: "ask", value: "x" } })))).toMatchObject({
            code: "Mismatch",
            subject: "i1",
          });
          expect(hostError(yield* Effect.exit(client["Interaction.Answer"]({ id: "zzz", answer: { type: "confirm", value: true } })))).toMatchObject({
            code: "NotFound",
          });
          yield* client["Interaction.Answer"]({ id: "i1", answer: { type: "confirm", value: true } });
          expect(yield* Fiber.join(confirm)).toBe(true);
          expect(yield* client["Interaction.List"]()).toEqual([]);
          yield* waitFor(events, (event) => event.type === "interaction-closed" && event.id === "i1");
          expect(hostError(yield* Effect.exit(client["Interaction.Answer"]({ id: "i1", answer: { type: "confirm", value: false } })))).toMatchObject({
            code: "NotFound",
          });

          const ask = yield* Effect.forkChild(host.core.run(interaction.ask("Name?")));
          yield* waitFor(events, (event) => event.type === "interaction" && event.request.id === "i2");
          yield* client["Interaction.Dismiss"]({ id: "i2" });
          expect(interactionError(yield* Fiber.await(ask))).toMatchObject({ reason: "Dismissed" });

          // Interrupting the asker withdraws the question from every client.
          const withdrawn = yield* Effect.forkChild(host.core.run(interaction.confirm("Still?")));
          yield* waitFor(events, (event) => event.type === "interaction" && event.request.id === "i3");
          yield* Fiber.interrupt(withdrawn);
          yield* waitFor(events, (event) => event.type === "interaction-closed" && event.id === "i3");
        }),
      ),
    30_000,
  );

  test(
    "replays open interactions to a client that subscribes later",
    () =>
      withHost((host) =>
        Effect.gen(function* () {
          const first = yield* subscribe(yield* host.connect("websocket"));
          const interaction = yield* host.core.run(Interaction);
          const select = yield* Effect.forkChild(
            host.core.run(
              interaction.select("Model?", [
                { value: "a", label: "A" },
                { value: "b", label: "B" },
              ]),
            ),
          );
          yield* waitFor(first, (event) => event.type === "interaction");
          const second = yield* host.connect("websocket");
          const secondEvents = yield* second["Host.Events"]({ answers: true }, { asQueue: true });
          const [subscribed, replayed] = yield* waitFor(secondEvents, (event) => event.type === "interaction");
          // A subscription opens with `subscribed`; the question open before it is replayed next.
          expect(subscribed).toEqual({ type: "subscribed" });
          expect(replayed).toMatchObject({ type: "interaction", request: { type: "select", id: "i1" } });
          expect(hostError(yield* Effect.exit(second["Interaction.Answer"]({ id: "i1", answer: { type: "select", value: "z" } })))).toMatchObject({
            code: "Mismatch",
          });
          yield* second["Interaction.Answer"]({ id: "i1", answer: { type: "select", value: "b" } });
          expect(yield* Fiber.join(select)).toBe("b");
        }),
      ),
    30_000,
  );

  test("serves the commands plugin's channels: the list, a run where and for whom the caller says, and the list again when it changes", () => {
    const later = Deferred.makeUnsafe<void>();
    // `test.where` answers where it ran and for whom; `test.later` comes once `later` is done.
    const where = definePlugin({
      id: "where",
      layer: Layer.effectDiscard(
        Effect.gen(function* () {
          const owner = yield* PluginContext;
          yield* owner.add(Commands, {
            id: "test.where",
            title: "Where",
            category: "Test",
            run: ({ cwd, sessionId }) =>
              Effect.map(Effect.service(InteractionOrigin), (origin) => ({ message: [cwd, sessionId ?? "-", origin ?? "-"].join(" ") })),
          });
          const added = owner.add(Commands, { id: "test.later", title: "Later", category: "Test", run: () => Effect.void });
          yield* Effect.forkScoped(Effect.andThen(Deferred.await(later), Effect.orDie(added)));
        }),
      ),
    });
    const ids = (list: unknown) => (list as readonly CommandInfo[]).map((info) => info.id);
    return withHost(
      (host) =>
        Effect.gen(function* () {
          const client = yield* host.connect("websocket");
          const events = yield* subscribe(client);
          const changes = yield* Queue.unbounded<unknown>();
          yield* Effect.forkChild(Stream.runForEach(client["Channel.Open"]({ id: "commands.changes" }), (list) => Queue.offer(changes, list)));
          // The first list is every command now: the stream is live, and a client resyncs from it.
          expect(ids(yield* Queue.take(changes))).toEqual(["test.greet", "test.where"]);
          expect(yield* client["Channel.Call"]({ id: "commands.list" })).toEqual([
            { id: "test.greet", title: "Greet…", category: "Test", source: "greeter" },
            { id: "test.where", title: "Where", category: "Test", source: "where" },
          ]);

          // In the host's directory unless the caller names one, and with the caller's origin.
          expect(yield* client["Channel.Call"]({ id: "commands.run", payload: { id: "test.where" } })).toEqual({ message: "/work - -" });
          expect(
            yield* client["Channel.Call"]({ id: "commands.run", payload: { id: "test.where", cwd: "/project", sessionId: "s1", origin: "palette-1" } }),
          ).toEqual({ message: "/project s1 palette-1" });

          // A refused run's reason is the code, and its command the subject.
          const dismissed = yield* Effect.forkChild(client["Channel.Call"]({ id: "commands.run", payload: { id: "test.greet" } }));
          const [asked] = (yield* waitFor(events, (event) => event.type === "interaction")).slice(-1);
          if (asked?.type !== "interaction") throw new Error("expected an interaction");
          yield* client["Interaction.Dismiss"]({ id: asked.request.id });
          expect(hostError(yield* Fiber.await(dismissed))).toMatchObject({ code: "Cancelled", subject: "test.greet" });
          expect(hostError(yield* Effect.exit(client["Channel.Call"]({ id: "commands.run", payload: { id: "nope" } })))).toMatchObject({
            code: "NotFound",
            subject: "nope",
          });

          yield* Deferred.succeed(later, undefined);
          expect(ids(yield* Queue.take(changes))).toEqual(["test.greet", "test.later", "test.where"]);
        }),
      {},
      undefined,
      [where],
    );
  }, 30_000);

  test(
    "a run waiting on its command ends Withdrawn at once when the commands plugin stops, despite a long dispose deadline; run again, it reaches the replacement",
    () =>
      withHost(
        (host) =>
          Effect.gen(function* () {
            const client = yield* host.connect("websocket");
            const events = yield* subscribe(client);
            const asked = (event: HostEvent) => event.type === "interaction";
            const question = (seen: readonly HostEvent[]) => {
              const last = seen.at(-1);
              if (last?.type !== "interaction") throw new Error("expected an interaction");
              return last.request.id;
            };
            // Waits on its question, which only the commands plugin's stopping ends here.
            const run = yield* Effect.forkChild(Effect.exit(client["Channel.Call"]({ id: "commands.run", payload: { id: "test.greet" } })));
            const first = question(yield* waitFor(events, asked));
            const started = Date.now();
            // The transport needs none of it, so the connection stays: nothing but the channel's own plugin restarts.
            yield* host.core.restart("commands.registry", { force: true });
            expect(hostError(yield* Fiber.join(run))).toMatchObject({ code: "Withdrawn", subject: "commands.run" });
            expect(Date.now() - started).toBeLessThan(5_000);
            yield* waitFor(events, (event) => event.type === "interaction-closed" && event.id === first);

            const again = yield* Effect.forkChild(client["Channel.Call"]({ id: "commands.run", payload: { id: "test.greet" } }));
            const second = question(yield* waitFor(events, asked));
            yield* client["Interaction.Answer"]({ id: second, answer: { type: "ask", value: "Ada" } });
            expect(yield* Fiber.join(again)).toEqual({ message: "Hello, Ada, in /work" });
          }),
        {},
        undefined,
        [],
        { dispose: Duration.seconds(30) },
      ),
    30_000,
  );

  test("keeps a generated token in <home>/token across restarts and host starts; a configured token wins", async () => {
    const home = await mkdtemp(join(tmpdir(), "lemma-transport-"));
    const file = join(home, "token");
    try {
      const token = await withHost(
        (host) =>
          Effect.gen(function* () {
            yield* host.core.restart("transport.server");
            const found = yield* readDiscovery(host.home);
            expect(found?.token).toBe(host.token);
            expect(yield* Effect.promise(() => fetch(`${found!.url}/api/health?token=${encodeURIComponent(host.token)}`).then((r) => r.status))).toBe(200);
            return host.token;
          }),
        {},
        home,
      );
      expect((await readFile(file, "utf8")).trim()).toBe(token);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      // A new host with the same home: the clients it served before still hold a valid token.
      expect(await withHost((host) => Effect.succeed(host.token), {}, home)).toBe(token);
      expect(await withHost((host) => Effect.succeed(host.token), { token: "configured" }, home)).toBe("configured");
      expect((await readFile(file, "utf8")).trim()).toBe(token);
      // Deleting the file rotates the token at the next start.
      await rm(file);
      const rotated = await withHost((host) => Effect.succeed(host.token), {}, home);
      expect(rotated).not.toBe(token);
      expect((await readFile(file, "utf8")).trim()).toBe(rotated);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }, 30_000);

  test("hosts creating the token file at once agree on one token; an empty file is an error, not a new token", async () => {
    const home = join(await mkdtemp(join(tmpdir(), "lemma-transport-")), "home");
    try {
      const tokens = await Effect.runPromise(
        Effect.all(
          Array.from({ length: 8 }, () => loadToken(home)),
          { concurrency: "unbounded" },
        ),
      );
      expect(new Set(tokens).size).toBe(1);
      expect(tokens[0]).toMatch(/^[\w-]{32}$/);
      expect(await readdir(home)).toEqual(["token"]);
      expect((await stat(home)).mode & 0o777).toBe(0o700);
      await writeFile(join(home, "token"), "  \n");
      const exit = await Effect.runPromiseExit(loadToken(home));
      expect(Option.getOrUndefined(Exit.findErrorOption(exit))?.message).toBe(
        `${join(home, "token")} is empty; delete it and restart the host to generate a new token`,
      );
    } finally {
      await rm(join(home, ".."), { recursive: true, force: true });
    }
  });

  test("without subscribers the question falls through to the terminal", () =>
    withHost((host) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(host.core.run(Effect.flatMap(Interaction, (interaction) => interaction.confirm("Anyone?"))));
        expect(interactionError(exit)).toMatchObject({ reason: "Unavailable", message: "No answerer is attached" });
      }),
    ));

  test(
    "a subscriber that only watches holds no question, and sees those an answering one holds",
    () =>
      withHost((host) =>
        Effect.gen(function* () {
          const watcher = yield* subscribe(yield* host.connect("websocket"), false);
          const interaction = yield* host.core.run(Interaction);
          // Nobody to answer it: it falls through at once, as with no subscriber, instead of waiting on the watcher.
          expect(interactionError(yield* Effect.exit(interaction.confirm("Anyone?")))).toMatchObject({
            reason: "Unavailable",
            message: "No answerer is attached",
          });

          const answerer = yield* host.connect("websocket");
          yield* subscribe(answerer);
          const confirm = yield* Effect.forkChild(interaction.confirm("Proceed?"));
          const [asked] = (yield* waitFor(watcher, (event) => event.type === "interaction")).slice(-1);
          expect(asked).toMatchObject({ type: "interaction", request: { title: "Proceed?" } });
          if (asked?.type !== "interaction") throw new Error("expected an interaction");
          yield* answerer["Interaction.Answer"]({ id: asked.request.id, answer: { type: "confirm", value: true } });
          expect(yield* Fiber.join(confirm)).toBe(true);
          yield* waitFor(watcher, (event) => event.type === "interaction-closed" && event.id === asked.request.id);
        }),
      ),
    30_000,
  );

  /** A subscriber in a scope of its own, which `leave` closes. */
  const joining = (host: Parameters<Parameters<typeof withHost>[0]>[0], answers: boolean) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const events = yield* Scope.provide(
        Effect.flatMap(host.connect("websocket"), (client) => subscribe(client, answers)),
        scope,
      );
      return { events, leave: Scope.close(scope, Exit.void) };
    });

  test(
    "a watcher that stays keeps no question once its answerer left: it fails after the grace period",
    () =>
      withHost((host) =>
        Effect.gen(function* () {
          const interaction = yield* host.core.run(Interaction);
          const watcher = yield* joining(host, false);
          const answerer = yield* joining(host, true);
          const confirm = yield* Effect.forkChild(interaction.confirm("Held?"));
          yield* waitFor(watcher.events, (event) => event.type === "interaction");
          yield* answerer.leave;
          expect(interactionError(yield* Fiber.await(confirm))).toMatchObject({ reason: "Unavailable" });
        }),
      ),
    30_000,
  );

  test(
    "a watcher that joins in the grace period does not hold the question, though it is shown it",
    () =>
      withHost((host) =>
        Effect.gen(function* () {
          const interaction = yield* host.core.run(Interaction);
          const answerer = yield* joining(host, true);
          const confirm = yield* Effect.forkChild(interaction.confirm("Held?"));
          yield* waitFor(answerer.events, (event) => event.type === "interaction");
          yield* answerer.leave;
          const watcher = yield* joining(host, false);
          yield* waitFor(watcher.events, (event) => event.type === "interaction");
          expect(interactionError(yield* Fiber.await(confirm))).toMatchObject({ reason: "Unavailable" });
          yield* waitFor(watcher.events, (event) => event.type === "interaction-closed");
        }),
      ),
    30_000,
  );

  test(
    "fails Unavailable when every client stays away past the grace period",
    () =>
      withHost((host) =>
        Effect.gen(function* () {
          const interaction = yield* host.core.run(Interaction);
          const confirm = yield* Effect.scoped(
            Effect.gen(function* () {
              const events = yield* subscribe(yield* host.connect("websocket"));
              const confirm = yield* Effect.forkChild(host.core.run(interaction.confirm("Still there?")));
              yield* waitFor(events, (event) => event.type === "interaction");
              return confirm;
            }),
          );
          const error = interactionError(yield* Fiber.await(confirm));
          expect(error).toMatchObject({ reason: "Unavailable" });
          expect(error.message).toContain("disconnected");
        }),
      ),
    30_000,
  );

  /** `sizes.text`: `words` words; `sizes.words`, a stream: that many words, then nothing more until it is closed. */
  const sizes = definePlugin({
    id: "sizes",
    layer: Layer.effectDiscard(
      Effect.flatMap(PluginContext, (owner) =>
        Effect.andThen(
          owner.add(
            Channels,
            serveChannel({ kind: "call", id: "sizes.text", payload: Schema.Number, success: Schema.String }, (words) => Effect.succeed("lemma ".repeat(words))),
          ),
          owner.add(
            Channels,
            serveChannel({ kind: "stream", id: "sizes.words", payload: Schema.Number, success: Schema.String }, (words) =>
              Stream.concat(Stream.make("lemma ".repeat(words)), Stream.never),
            ),
          ),
        ),
      ).pipe(Effect.orDie),
    ),
  });
  const call = (id: string, words: number) => ({ _tag: "Request", id, tag: "Channel.Call", payload: { id: "sizes.text", payload: words }, headers: [] });

  test("compresses a WebSocket message of 1 KiB or more for a client that accepts it, and none smaller; off, it offers none", async () => {
    for (const compression of [true, false]) {
      const { extensions, frames } = await withHost(
        (host) => Effect.promise(() => exchange(host, [call("1", 2), call("2", 20_000)])),
        { compression },
        undefined,
        [sizes],
      );
      const replies = frames.map((frame) => ({ ...frame, reply: JSON.parse(frame.compressed ? inflated(frame.payload) : frame.payload.toString()) }));
      expect(replies.map(({ reply }) => [reply.requestId, reply.exit.value.length])).toEqual([
        ["1", 12],
        ["2", 120_000],
      ]);
      if (compression) {
        // As browsers offer it; without context takeover, which is what makes `ws` keep to the threshold.
        expect(extensions).toBe("permessage-deflate; server_no_context_takeover");
        expect(replies.map(({ compressed }) => compressed)).toEqual([false, true]);
        expect(replies[1]!.payload.length).toBeLessThan(2_000);
      } else {
        expect(extensions).toBeUndefined();
        expect(replies.map(({ compressed }) => compressed)).toEqual([false, false]);
      }
    }
  });

  test("compresses an HTTP exchange's whole replies of 1 KiB or more as the client accepts, and a stream's not, so the socket bounds it; off, none", async () => {
    /** One exchange of `requests`, its replies decoded from the encoding they came in. */
    const post = async (host: { readonly url: string; readonly token: string }, accept: string | undefined, requests: readonly object[]) => {
      const headers = { authorization: `Bearer ${host.token}`, ...(accept === undefined ? {} : { "accept-encoding": accept }) };
      const response = await rawGet(host.url, "/rpc/http", headers, "POST", requests.map((each) => `${JSON.stringify(each)}\n`).join(""));
      const encoding = response.headers["content-encoding"];
      const body = encoding === "gzip" ? gunzipSync(response.body) : encoding === "br" ? brotliDecompressSync(response.body) : response.body;
      const replies = body
        .toString()
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as { readonly _tag: string; readonly exit?: { readonly value: string } });
      return { encoding, bytes: response.body.length, text: replies.find((reply) => reply._tag === "Exit")?.exit?.value };
    };
    for (const compression of [true, false]) {
      await withHost(
        (host) =>
          Effect.gen(function* () {
            const big = yield* Effect.promise(() => post(host, "gzip, deflate", [call("1", 20_000)]));
            expect(big.text).toBe("lemma ".repeat(20_000));
            expect(big.encoding).toBe(compression ? "gzip" : undefined);
            if (compression) expect(big.bytes).toBeLessThan(2_000);
            const preferred = yield* Effect.promise(() => post(host, "gzip, br", [call("2", 20_000)]));
            expect(preferred).toMatchObject({ encoding: compression ? "br" : undefined, text: "lemma ".repeat(20_000) });
            expect(yield* Effect.promise(() => post(host, undefined, [call("3", 20_000)]))).toMatchObject({ encoding: undefined });
            // A reply too small to gain goes as it is, however many times it is made.
            for (let attempt = 0; attempt < 20; attempt++)
              expect(yield* Effect.promise(() => post(host, "gzip, br", [call(`small-${attempt}`, 2)]))).toMatchObject({
                encoding: undefined,
                text: "lemma lemma ",
              });

            // Effect's client over `fetch`, as the CLI's is: it offers gzip, and reads what comes back.
            const client = yield* host.connect("http");
            expect(yield* client["Channel.Call"]({ id: "sizes.text", payload: 50_000 })).toBe("lemma ".repeat(50_000));

            // A stream that has sent one element and waits: the element has arrived before it ends, uncompressed, so a client
            // that stops reading fills the socket and stops the stream (channels.test.ts, "a synchronous endless stream").
            const opened = yield* Effect.promise(
              () =>
                new Promise<{ readonly encoding: string | undefined; readonly first: string }>((resolve, reject) => {
                  const request = httpRequest(
                    `${host.url}/rpc/http`,
                    { method: "POST", headers: { authorization: `Bearer ${host.token}`, "accept-encoding": "gzip" } },
                    (response) => {
                      const encoding = response.headers["content-encoding"];
                      const body = encoding === "gzip" ? response.pipe(createGunzip()) : response;
                      let buffer = "";
                      body.on("data", (chunk: Buffer) => {
                        buffer += chunk.toString();
                        const line = buffer.split("\n").find((each) => each.includes('"Chunk"'));
                        if (line === undefined) return;
                        request.destroy();
                        resolve({ encoding, first: (JSON.parse(line) as { readonly values: readonly string[] }).values[0]! });
                      });
                      body.on("error", reject);
                    },
                  );
                  request.on("error", (error) => (request.destroyed ? undefined : reject(error)));
                  request.end(
                    `${JSON.stringify({ _tag: "Request", id: "s", tag: "Channel.Open", payload: { id: "sizes.words", payload: 400 }, headers: [] })}\n`,
                  );
                }),
            );
            expect(opened).toEqual({ encoding: undefined, first: "lemma ".repeat(400) });
          }),
        { compression },
        undefined,
        [sizes],
      );
    }
  });

  test("serves a static web app with SPA fallback and no token", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lemma-web-"));
    try {
      await mkdir(join(dir, "assets"));
      await writeFile(join(dir, "index.html"), "<!doctype html><title>lemma</title>");
      await writeFile(join(dir, "assets", "app.js"), "console.log(1)");
      await writeFile(join(dir, "..well-known.txt"), "dots");
      await writeFile(join(tmpdir(), "lemma-secret.txt"), "secret");
      await withHost(
        (host) =>
          Effect.gen(function* () {
            const get = (path: string) =>
              Effect.promise(async () => {
                const response = await fetch(`${host.url}${path}`);
                return { status: response.status, type: response.headers.get("content-type"), body: await response.text() };
              });
            expect(yield* get("/")).toMatchObject({ status: 200, body: "<!doctype html><title>lemma</title>" });
            expect(yield* get("/assets/app.js")).toMatchObject({ status: 200, body: "console.log(1)" });
            expect((yield* get("/assets/app.js")).type).toContain("javascript");
            expect(yield* get("/sessions/s1")).toMatchObject({ status: 200, body: "<!doctype html><title>lemma</title>" });
            expect((yield* get("/assets/missing.js")).status).toBe(404);
            expect((yield* get("/%2e%2e/lemma-secret.txt")).status).toBe(404);
            expect((yield* get("/..%2flemma-secret.txt")).status).toBe(404);
            // A name starting with ".." is still inside.
            expect(yield* get("/..well-known.txt")).toMatchObject({ status: 200, body: "dots" });
          }),
        { staticDir: dir },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(join(tmpdir(), "lemma-secret.txt"), { force: true });
    }
  });

  test("sends the build's compressed copy of a file that the request accepts, and caches what assets/ holds for a year", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lemma-web-"));
    try {
      const script = Buffer.from(`console.log(${JSON.stringify("lemma ".repeat(400))});`);
      const page = Buffer.from(`<!doctype html><title>lemma</title><script src="/assets/app-a1b2c3d4.js"></script>${"<!-- … -->".repeat(200)}`);
      await mkdir(join(dir, "assets"));
      for (const [path, data] of [
        ["assets/app-a1b2c3d4.js", script],
        ["index.html", page],
      ] as const) {
        await writeFile(join(dir, path), data);
        await writeFile(join(dir, `${path}.br`), brotliCompressSync(data));
        await writeFile(join(dir, `${path}.gz`), gzipSync(data));
      }
      // A copy older than its file was left by another build: never sent.
      await writeFile(join(dir, "assets", "stale.js"), script);
      await writeFile(join(dir, "assets", "stale.js.gz"), gzipSync(Buffer.from("old")));
      const past = new Date(Date.now() - 60_000);
      await utimes(join(dir, "assets", "stale.js.gz"), past, past);
      await withHost(
        (host) =>
          Effect.promise(async () => {
            const asset = "/assets/app-a1b2c3d4.js";
            const br = await rawGet(host.url, asset, { "accept-encoding": "gzip, deflate, br, zstd" });
            expect(br.status).toBe(200);
            expect(br.headers["content-encoding"]).toBe("br");
            expect(br.headers["content-type"]).toContain("javascript");
            expect(br.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
            expect(br.headers["vary"]).toBe("accept-encoding");
            expect(brotliDecompressSync(br.body)).toEqual(script);
            expect(br.body.length).toBeLessThan(script.length / 10);

            const gzip = await rawGet(host.url, asset, { "accept-encoding": "br;q=0, gzip" });
            expect(gzip.headers["content-encoding"]).toBe("gzip");
            expect(gunzipSync(gzip.body)).toEqual(script);
            expect((await rawGet(host.url, asset, { "accept-encoding": "*" })).headers["content-encoding"]).toBe("br");
            expect((await rawGet(host.url, asset, { "accept-encoding": "*, br;q=0" })).headers["content-encoding"]).toBe("gzip");
            const plain = await rawGet(host.url, asset, {});
            expect(plain.headers["content-encoding"]).toBeUndefined();
            expect(plain.body).toEqual(script);
            // Each representation is a tag of its own, so a cache never answers one encoding's request with another's.
            expect(new Set([br.headers["etag"], gzip.headers["etag"], plain.headers["etag"]]).size).toBe(3);

            const stale = await rawGet(host.url, "/assets/stale.js", { "accept-encoding": "gzip" });
            expect(stale.headers["content-encoding"]).toBeUndefined();
            expect(stale.body).toEqual(script);

            // The page, and the client-side routes that fall back to it, are revalidated: unchanged, a 304 with no body.
            for (const path of ["/", "/index.html", "/threads/t1"]) {
              const first = await rawGet(host.url, path, { "accept-encoding": "gzip, br" });
              expect(first.status).toBe(200);
              expect(first.headers["content-encoding"]).toBe("br");
              expect(first.headers["cache-control"]).toBe("no-cache");
              expect(brotliDecompressSync(first.body)).toEqual(page);
              const etag = first.headers["etag"]!;
              const again = await rawGet(host.url, path, { "accept-encoding": "gzip, br", "if-none-match": etag });
              expect(again.status).toBe(304);
              expect(again.body.length).toBe(0);
              expect(again.headers["etag"]).toBe(etag);
              expect(again.headers["cache-control"]).toBe("no-cache");
              expect(again.headers["content-encoding"]).toBeUndefined();
              const dated = await rawGet(host.url, path, { "accept-encoding": "gzip, br", "if-modified-since": first.headers["last-modified"]! });
              expect(dated.status).toBe(304);
              // Another encoding is another representation: its tag does not match.
              expect((await rawGet(host.url, path, { "accept-encoding": "gzip", "if-none-match": etag })).status).toBe(200);
            }
            expect((await rawGet(host.url, asset, { "if-none-match": '"other"' })).status).toBe(200);
          }),
        { staticDir: dir },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("removes the discovery file and releases the port on shutdown, even with a client attached", async () => {
    const home = await mkdtemp(join(tmpdir(), "lemma-transport-"));
    try {
      const started = Date.now();
      const url = await withHost(
        (host) =>
          Effect.gen(function* () {
            yield* subscribe(yield* host.connect("websocket"));
            expect(yield* readDiscovery(host.home)).toMatchObject({ url: host.url, token: host.token, pid: process.pid });
            expect((yield* Effect.promise(() => stat(join(host.home, "transport.json")))).mode & 0o777).toBe(0o600);
            return host.url;
          }),
        {},
        home,
      );
      expect(Date.now() - started).toBeLessThan(5000);
      expect(existsSync(join(home, "transport.json"))).toBe(false);
      const port = Number(new URL(url).port);
      await expect(fetch(`${url}/api/health`)).rejects.toThrow();
      await new Promise<void>((resolve, reject) => {
        const server = createServer()
          .once("error", reject)
          .listen(port, "127.0.0.1", () => server.close(() => resolve()));
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
  test("stops promptly and frees the port while a client is still connected", async () => {
    // The client outlives the host, as a browser tab does when a reload restarts the transport.
    const clientScope = await Effect.runPromise(Scope.make());
    try {
      const started = Date.now();
      const url = await withHost((host) =>
        Effect.gen(function* () {
          const client = yield* Scope.provide(host.connect("websocket"), clientScope);
          yield* Effect.forkIn(Stream.runDrain(client["Host.Events"]({ answers: true })), clientScope);
          yield* client["Host.Info"]();
          return host.url;
        }),
      );
      expect(Date.now() - started).toBeLessThan(5000);
      const port = Number(new URL(url).port);
      await new Promise<void>((resolve, reject) => {
        const server = createServer()
          .once("error", reject)
          .listen(port, "127.0.0.1", () => server.close(() => resolve()));
      });
    } finally {
      await Effect.runPromise(Scope.close(clientScope, Exit.void));
    }
  });
});

/** A frame as the host sent it: whether it is compressed (RSV1), and its payload as it crossed. */
interface Frame {
  readonly compressed: boolean;
  readonly payload: Buffer;
}

/** A client's text frame: masked, as a client's must be, with a zero key, which leaves the payload as it is. */
const clientFrame = (text: string): Buffer => {
  const payload = Buffer.from(text);
  const length = payload.length < 126 ? Buffer.from([0x80 | payload.length]) : Buffer.from([0x80 | 126, payload.length >> 8, payload.length & 0xff]);
  return Buffer.concat([Buffer.from([0x81]), length, Buffer.alloc(4), payload]);
};

/** A compressed frame's payload, inflated (RFC 7692: the tail its sender took off put back). */
const inflated = (payload: Buffer): string =>
  inflateRawSync(Buffer.concat([payload, Buffer.from([0x00, 0x00, 0xff, 0xff])]), { finishFlush: zlibConstants.Z_SYNC_FLUSH }).toString();

/**
 * The host's `/rpc` over a bare TCP socket, offering `permessage-deflate` as a browser does, so what crosses the wire
 * shows: the extensions it accepted, and its frames, one per request sent.
 */
const exchange = (host: { readonly url: string; readonly token: string }, requests: readonly unknown[]) =>
  new Promise<{ readonly extensions: string | undefined; readonly frames: Frame[] }>((resolve, reject) => {
    const { hostname, port, host: authority } = new URL(host.url);
    const socket = connectTcp(Number(port), hostname);
    socket.on("error", reject);
    socket.write(
      [
        `GET /rpc?token=${encodeURIComponent(host.token)} HTTP/1.1`,
        `Host: ${authority}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        "Sec-WebSocket-Version: 13",
        `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
        "Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits",
        "",
        "",
      ].join("\r\n"),
    );
    let buffer = Buffer.alloc(0);
    let upgraded = false;
    let extensions: string | undefined;
    const frames: Frame[] = [];
    socket.on("data", (data) => {
      buffer = Buffer.concat([buffer, data]);
      if (!upgraded) {
        const end = buffer.indexOf("\r\n\r\n");
        if (end === -1) return;
        upgraded = true;
        extensions = /^sec-websocket-extensions: (.*)$/im.exec(buffer.subarray(0, end).toString())?.[1]?.trim();
        buffer = buffer.subarray(end + 4);
        for (const request of requests) socket.write(clientFrame(JSON.stringify(request)));
      }
      // The host's frames are unmasked: a header, then the payload.
      while (buffer.length >= 2) {
        const short = buffer[1]! & 0x7f;
        const [length, start] = short === 126 ? [buffer.readUInt16BE(2), 4] : short === 127 ? [Number(buffer.readBigUInt64BE(2)), 10] : [short, 2];
        if (buffer.length < start + length) break;
        frames.push({ compressed: (buffer[0]! & 0x40) !== 0, payload: Buffer.from(buffer.subarray(start, start + length)) });
        buffer = buffer.subarray(start + length);
      }
      if (frames.length < requests.length) return;
      socket.destroy();
      resolve({ extensions, frames });
    });
  });
