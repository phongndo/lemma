// @vitest-environment happy-dom
import { BrowserHost } from "@effect/ui/html";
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

/** Runs the plugin's setup over fakes, and returns its settings section and what it was asked to do. */
const start = (initial: McpState) => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const added = new Map<string, any>();
  const calls: { readonly name: string; readonly args: unknown }[] = [];
  const params = state<Readonly<Record<string, string>>>({});
  let follow: ((value: McpState) => void) | undefined;
  const services = {
    slots: { add: (slot: Slot<any>, item: any) => (added.set(`${slot.name}:${item.id}`, item), () => {}) },
    client: {
      follow: (_channel: unknown, _input: unknown, next: (value: McpState) => void) => ((follow = next), next(initial), () => {}),
      channel: { call: async (channel: { readonly name?: string }, args: unknown) => void calls.push({ name: String(channel.name ?? channel), args }) },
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
});
