// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { extendWebPlugin, get, island, pageState, providePageSlots, set, state } from "@lemma/web";
import type { Slot, SlotItem, SlotsService, WebPluginDefinition } from "@lemma/web";
import { ComposerControls } from "@lemma/threads";
import { Actions } from "@lemma/actions";
import type { ModelInfo } from "@lemma/llm";
import type { ModelsService } from "@lemma/llm/web";
import plugin from "../src/index.ts";

const running: (() => void)[] = [];
const mount = (component: unknown) => {
  const element = document.createElement("div");
  document.body.append(element);
  running.push(island(component, {}, element).dispose);
  return element;
};
afterEach(() => {
  for (const dispose of running.splice(0)) dispose();
  document.body.innerHTML = "";
  providePageSlots(undefined);
});

/** Slots over plain atoms, which the plugin adds to and its views read. */
const fakeSlots = () => {
  const items = new Map<string, ReturnType<typeof state<readonly SlotItem<any>[]>>>();
  const atomOf = (slot: Slot<any>) => {
    let found = items.get(slot.name);
    if (found === undefined) items.set(slot.name, (found = pageState<readonly SlotItem<any>[]>([])));
    return found;
  };
  return {
    list: (slot: Slot<any>) => get(atomOf(slot)),
    first: (slot: Slot<any>) => get(atomOf(slot))[0],
    get: (slot: Slot<any>, id: string) => get(atomOf(slot)).find((item) => item.id === id),
    add: (slot: Slot<any>, item: SlotItem<any>) => {
      set(atomOf(slot), (all) => [...all, item]);
      return () => set(atomOf(slot), (all) => all.filter((each) => each !== item));
    },
    fail: () => {},
  } as unknown as SlotsService;
};

const model = (ref: string, name: string): ModelInfo =>
  ({ ref, id: ref, name, provider: "p", contextWindow: 200_000, reasoning: true, input: ["text"] }) as unknown as ModelInfo;

describe("the model picker", () => {
  test("names the composer's model, and lists the models when opened", async () => {
    let definition: WebPluginDefinition<any, any, any> | undefined;
    extendWebPlugin(plugin, (base) => (definition = base));
    const slots = fakeSlots();
    providePageSlots(slots);
    const list = [model("p/a", "Alpha"), model("p/b", "Beta")];
    const models = {
      models: () => list,
      providers: () => [],
      selected: () => list[0],
      preferred: () => "p/a",
      modelsLoaded: () => true,
      favorites: () => [],
      toggleFavorite: vi.fn(),
      choose: vi.fn(),
      thinking: () => undefined,
      chooseThinking: () => {},
    } as unknown as ModelsService;
    definition!.setup({ models, slots }, { onCleanup: () => {} } as never);
    const control = slots.get(ComposerControls, "model")!;
    const open = slots.get(Actions, "model-picker.open")!;
    expect(open.when?.()).toBe(false);
    const element = mount(control.component);
    await vi.waitFor(() => expect(element.querySelector(".picker-label")?.textContent).toBe("Alpha"));
    // Its action opens the picker while it is drawn.
    await vi.waitFor(() => expect(open.when?.()).toBe(true));
    (element.querySelector("button[aria-haspopup]") as HTMLButtonElement).click();
    element.querySelector<HTMLElement>("[popover]")?.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }));
    await vi.waitFor(() => expect([...element.querySelectorAll(".model-row .model-name")].map((row) => row.textContent)).toEqual(["Alpha", "Beta"]));
    // The star favorites the model, and does not pick it.
    element.querySelector<HTMLButtonElement>('.model-row[data-ref="p/b"] .model-star')!.click();
    expect(models.toggleFavorite).toHaveBeenCalledWith("p/b");
    expect(models.choose).not.toHaveBeenCalled();
    element.querySelector<HTMLElement>('.model-row[data-ref="p/b"]')!.click();
    expect(models.choose).toHaveBeenCalledWith("p/b");
    running.splice(0).forEach((dispose) => dispose());
    await vi.waitFor(() => expect(open.when?.()).toBe(false));
  });
});
