// @vitest-environment happy-dom
import { BrowserHost } from "@effect/ui/html";
import { McpChannels } from "@lemma/mcp";
import type { McpServerStatus, McpState } from "@lemma/mcp";
import { SettingsSections } from "@lemma/settings";
import { DialogPart } from "@lemma/look";
import type { DialogProps } from "@lemma/look";
import { extendWebPlugin, get, providePageSlots, set, state, view } from "@lemma/web";
import type { Slot, SlotItem, SlotsService } from "@lemma/web";
import { Effect, Fiber, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "../src/web.ts";

const running: Fiber.Fiber<unknown, unknown>[] = [];
const mount = (component: unknown) => {
  const element = document.createElement("div");
  document.body.append(element);
  running.push(Layer.launch(BrowserHost.mount(component as never, {} as never, element) as Layer.Layer<never>).pipe(Effect.runFork));
  return element;
};
afterEach(async () => {
  for (const fiber of running.splice(0)) await Effect.runPromise(Fiber.interrupt(fiber));
  document.body.innerHTML = "";
  providePageSlots(undefined);
});

/** Slots that hold a plain dialog, and nothing else. */
const withDialog = () => {
  const PlainDialog = view<DialogProps>("PlainDialog", (h, props) => h.div.class("dialog", props.class).children(props.children));
  const item: SlotItem<any> = { id: "plain", component: PlainDialog };
  const first = (slot: Slot<any>) => (slot.name === DialogPart.name ? item : undefined);
  providePageSlots({ list: (slot: Slot<any>) => (first(slot) === undefined ? [] : [item]), first, fail: () => undefined } as unknown as SlotsService);
};

const server = (patch: Partial<McpServerStatus>): McpServerStatus =>
  ({
    name: "github",
    state: "connected",
    enabled: true,
    sourceKind: "file",
    source: "mcp.json",
    target: "npx github",
    exposure: "codemode",
    entry: { command: "npx", args: ["github"] },
    tools: [{ name: "issues", exposure: "codemode", description: "Lists issues" }],
    ...patch,
  }) as unknown as McpServerStatus;

/** A promise and what settles it, for a test to answer a call when it chooses. */
const deferred = <A>() => {
  let resolve!: (value: A) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
/** Lets what is under way run on: the microtasks queued now and those they queue, with no timer. */
const settled = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

interface Call {
  readonly channel: unknown;
  readonly name: string;
  readonly args: any;
  readonly done: () => void;
  readonly fail: (error: unknown) => void;
}

/**
 * Runs the plugin's setup over fakes, and returns its settings section and what it was asked to do. Each call is
 * answered at once, or with `hold` waits in `calls` for the test to answer it.
 */
const start = (initial: McpState, options: { readonly hold?: boolean } = {}) => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const added = new Map<string, any>();
  const calls: Call[] = [];
  const params = state<Readonly<Record<string, string>>>({});
  let follow: ((value: McpState) => void) | undefined;
  const services = {
    slots: { add: (slot: Slot<any>, item: any) => (added.set(`${slot.name}:${item.id}`, item), () => {}) },
    client: {
      follow: (_channel: unknown, _input: unknown, next: (value: McpState) => void) => ((follow = next), next(initial), () => {}),
      channel: {
        call: (channel: { readonly name?: string }, args: unknown) => {
          const answer = deferred<void>();
          calls.push({ channel, name: String(channel.name ?? channel), args, done: () => answer.resolve(), fail: answer.reject });
          if (options.hold !== true) answer.resolve();
          return answer.promise;
        },
      },
    },
    notify: { report: () => {}, toast: () => 0, dismiss: () => {} },
    settings: {
      params: () => get(params),
      setParams: (patch: Record<string, string | undefined>) =>
        set(params, (now) => Object.fromEntries(Object.entries({ ...now, ...patch }).filter((entry): entry is [string, string] => entry[1] !== undefined))),
      open: () => {},
    },
  };
  const context = {
    id: "mcp.servers",
    onCleanup: () => {},
    action:
      (_name: string, fn: (...args: any[]) => unknown) =>
      (...args: any[]) =>
        void fn(...args),
  };
  definition.setup(services, context);
  const section = added.get(`${SettingsSections.name}:integrations`);
  return { section, calls, params, follow: (value: McpState) => follow?.(value) };
};

describe("Settings › Integrations", () => {
  it("lists the servers, opens one's details, and keeps what is typed in its form", async () => {
    const { section, params } = start({ servers: [server({})], file: "mcp.json" } as unknown as McpState);
    const element = mount(section.body);
    await vi.waitFor(() => expect(element.querySelector(".integration-row-title")?.textContent).toBe("github"));
    expect(element.querySelector(".integration-row-status")?.textContent).toBe("Connected · 1 tool");
    set(params, { item: "github" });
    await vi.waitFor(() => expect(element.querySelector(".mcp-detail h2")?.textContent).toBe("github"));
    expect(element.querySelector(".mcp-detail .muted.small")?.textContent).toBe("Connected · 1 tool");
    (element.querySelector('[aria-label="Edit github"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(element.querySelector(".mcp-form")).not.toBeNull());
    const description = element.querySelector('input[placeholder="What it offers, for the model"]') as HTMLInputElement;
    description.value = "Issues";
    description.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(description.value).toBe("Issues"));
    (element.querySelector(".mcp-tools-toggle") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(element.querySelector(".mcp-tool-name")?.textContent).toBe("issues"));
    expect(description.value).toBe("Issues");
  });

  it("opens the form adding one, and parses pasted JSON", async () => {
    withDialog();
    const { section, params } = start({ servers: [], file: "mcp.json" } as unknown as McpState);
    const element = mount(section.body);
    await vi.waitFor(() => expect(element.querySelector(".integrations-note")?.textContent).toBe("None yet."));
    set(params, { add: "server" });
    await vi.waitFor(() => expect(element.querySelector(".integrations-add .integrations-add-form-head h2")?.textContent).toBe("Add an MCP server"));
    expect(element.querySelector('input[data-autofocus][placeholder="github"]')).not.toBeNull();
  });

  it("names the servers pasted JSON adds, and adds them", async () => {
    withDialog();
    const { section, params, calls } = start({ servers: [server({})], file: "mcp.json" } as unknown as McpState);
    set(params, { add: "server" });
    const element = mount(section.body);
    await vi.waitFor(() => expect(element.querySelector(".mcp-add")).not.toBeNull());
    // Without a provider the segmented part draws its fallback, a select.
    const select = element.querySelector(".mcp-add select") as HTMLSelectElement;
    select.value = "json";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(element.querySelector("textarea")).not.toBeNull());
    const textarea = element.querySelector("textarea")!;
    textarea.value = JSON.stringify({ mcpServers: { github: { command: "gh" }, files: { command: "fs" } } });
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(element.querySelector(".integration-hint")?.textContent).toBe("Adds github (replacing the one you have), files."));
    const add = [...element.querySelectorAll(".integration-buttons button")].find((button) => button.textContent === "Add") as HTMLButtonElement;
    expect(add.disabled).toBe(false);
    add.click();
    await vi.waitFor(() => expect(calls.map((call) => (call.args as { server: string }).server)).toEqual(["github", "files"]));
    await vi.waitFor(() => expect(get(params)).toEqual({ item: "github" }));
  });

  it("keeps what is filled in while the JSON is pasted instead, and back", async () => {
    withDialog();
    const { section, params } = start({ servers: [], file: "mcp.json" } as unknown as McpState);
    set(params, { add: "server" });
    const element = mount(section.body);
    await vi.waitFor(() => expect(element.querySelector('.mcp-add input[placeholder="github"]')).not.toBeNull());
    const name = element.querySelector('.mcp-add input[placeholder="github"]') as HTMLInputElement;
    name.value = "linear";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    const select = element.querySelector(".mcp-add select") as HTMLSelectElement;
    select.value = "json";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(element.querySelector("textarea")).not.toBeNull());
    select.value = "form";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(element.querySelector('.mcp-add input[placeholder="github"]')).not.toBeNull());
    expect((element.querySelector('.mcp-add input[placeholder="github"]') as HTMLInputElement).value).toBe("linear");
  });

  it("saves a server's form once, however often it is sent before the first save ends", async () => {
    const { section, params, calls } = start({ servers: [server({})], file: "mcp.json" } as unknown as McpState, { hold: true });
    set(params, { item: "github" });
    const element = mount(section.body);
    await vi.waitFor(() => expect(element.querySelector('[aria-label="Edit github"]')).not.toBeNull());
    (element.querySelector('[aria-label="Edit github"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(element.querySelector(".mcp-form")).not.toBeNull());
    const form = element.querySelector(".mcp-form") as HTMLFormElement;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settled();
    expect(calls.filter((call) => call.channel === McpChannels.put)).toHaveLength(1);
  });

  it("shows a server's switch as asked while it turns, one turn at a time, and says when one fails", async () => {
    const { section, params, calls, follow } = start({ servers: [server({})], file: "mcp.json" } as unknown as McpState, { hold: true });
    set(params, { item: "github" });
    const element = mount(section.body);
    const toggle = () => element.querySelector('.mcp-detail input[aria-label="github on"]') as HTMLInputElement;
    await vi.waitFor(() => expect(toggle()).not.toBeNull());
    const flip = (on: boolean) => {
      toggle().checked = on;
      toggle().dispatchEvent(new Event("change", { bubbles: true }));
    };
    const turns = () => calls.filter((call) => call.channel === McpChannels.configure).map((call) => call.args.change.enabled);
    flip(false);
    await vi.waitFor(() => expect(turns()).toEqual([false]));
    flip(true);
    await settled();
    // The second turn waits for the first, and the switch shows it meanwhile.
    expect(turns()).toEqual([false]);
    expect(toggle().checked).toBe(true);
    calls[0]!.done();
    follow({ servers: [server({ enabled: false, state: "off" })], file: "mcp.json" } as unknown as McpState);
    await vi.waitFor(() => expect(turns()).toEqual([false, true]));
    expect(toggle().checked).toBe(true);
    calls[1]!.fail(new Error("the file is read-only"));
    await vi.waitFor(() => expect(element.querySelector(".mcp-detail")?.textContent).toContain("Could not turn it on: the file is read-only"));
    expect(toggle().checked).toBe(false);
    // Its row says so too, until the server is as asked.
    expect(element.querySelector(".integration-row-status")?.textContent).toBe("Could not turn it on");
  });
});
