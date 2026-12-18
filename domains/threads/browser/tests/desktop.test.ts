// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { Views } from "@lemma/threads";
import { Layers } from "@lemma/frame";
import { extendWebPlugin, get, island, pageState, providePageSlots, root, set, state, view } from "@lemma/web";
import type { Island, Slot, SlotItem, SlotsService, WebPluginContext, WebPluginDefinition } from "@lemma/web";

/** The desktop app's bridge, as its preload gives it: pages are Chromium's `<webview>`s. */
beforeAll(() => {
  (window as unknown as { lemmaDesktop: unknown }).lemmaDesktop = {
    browser: { partition: "persist:test", forwardKeys: () => {}, onOpen: () => () => {} },
  };
});

const ends: (() => void)[] = [];
const shown: Island<{}>[] = [];
afterEach(() => {
  for (const each of shown.splice(0)) each.dispose();
  for (const end of ends.splice(0)) end();
  providePageSlots(undefined);
  document.body.innerHTML = "";
  localStorage.clear();
});

/** A `<webview>` as Electron's is once attached: its methods, and its events with what they carry. */
const attached = (element: HTMLElement, url: string) => {
  let at = url;
  Object.assign(element, {
    canGoBack: () => true,
    canGoForward: () => false,
    getURL: () => at,
    loadURL: async (next: string) => void (at = next),
    reload: () => {},
    stop: () => {},
    getWebContentsId: () => 7,
    isDevToolsOpened: () => false,
  });
  return (type: string, detail: Record<string, unknown> = {}) => element.dispatchEvent(Object.assign(new Event(type), detail));
};

describe("a desktop page's load", () => {
  /** The page of `tab-1`, at `url`, attached and ready. */
  const page = async (url = "https://a.example/") => {
    const { createPages } = await import("../src/pages.ts");
    const made = root((dispose) => {
      ends.push(dispose);
      return createPages().pageFor("tab-1", url);
    });
    const send = attached(made.element, url);
    send("dom-ready");
    return { page: made, send };
  };

  test("is no longer loading once it has failed, and says why until it loads again", async () => {
    const { page: made, send } = await page();
    send("did-start-navigation", { isMainFrame: true, isInPlace: false, url: "https://nowhere.example/" });
    expect(made.loading()).toBe(true);
    send("did-fail-load", { isMainFrame: true, errorCode: -105, errorDescription: "ERR_NAME_NOT_RESOLVED", validatedURL: "https://nowhere.example/" });
    // Stop and the progress bar go with the failure note's coming, not a moment after it.
    expect(made.loading()).toBe(false);
    expect(made.failure()).toEqual({ url: "https://nowhere.example/", description: "ERR_NAME_NOT_RESOLVED" });
    send("did-stop-loading");
    expect(made.loading()).toBe(false);
    expect(made.failure()?.url).toBe("https://nowhere.example/");
    // Reloaded, it loads, and the note goes as it does.
    made.reload();
    expect(made.failure()).toBeUndefined();
    expect(made.loading()).toBe(true);
    send("did-stop-loading");
    expect(made.loading()).toBe(false);
    expect(made.failure()).toBeUndefined();
  });

  test("says it crashed, and is not loading, when its process goes", async () => {
    const { page: made, send } = await page();
    send("did-start-navigation", { isMainFrame: true, isInPlace: false, url: "https://a.example/next" });
    send("render-process-gone");
    expect(made.loading()).toBe(false);
    expect(made.failure()).toEqual({ url: "https://a.example/", description: "The page crashed." });
  });
});

/** Slots over plain atoms, which the plugin adds to and the test draws from. */
const fakeSlots = () => {
  const atoms = new Map<string, ReturnType<typeof state<readonly SlotItem<any>[]>>>();
  const atomOf = (slot: Slot<any>) => {
    let found = atoms.get(slot.name);
    if (found === undefined) atoms.set(slot.name, (found = pageState<readonly SlotItem<any>[]>([])));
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
    fail: (_slot: Slot<any>, _item: SlotItem<any>, error: unknown) => {
      throw error;
    },
  } as unknown as SlotsService;
};

describe("the address bar", () => {
  /** The plugin set up over fakes, tab `tab-1`'s browser drawn with its page at `url`, attached and ready. */
  const start = async (url: string) => {
    localStorage.setItem("lemma.threads.browser.pages", JSON.stringify({ "tab-1": url }));
    let definition: WebPluginDefinition<any, any, any> | undefined;
    const { default: browser } = await import("../src/index.ts");
    extendWebPlugin(browser, (found) => (definition = found));
    const slots = fakeSlots();
    providePageSlots(slots);
    const plugin = {
      id: "threads.browser",
      config: { search: "https://search.example/?q=%s" },
      listen: (target: EventTarget, type: string, listener: () => void) => {
        target.addEventListener(type, listener);
        return () => target.removeEventListener(type, listener);
      },
      onCleanup: (cleanup: () => void) => void ends.push(cleanup),
      action:
        (_name: string, run: (...args: unknown[]) => unknown) =>
        (...args: unknown[]) =>
          void run(...args),
    } as unknown as WebPluginContext<unknown>;
    const services = {
      slots,
      pane: { tabs: () => [{ id: "tab-1", view: "browser" }], open: () => undefined },
      webPlugins: { list: () => [], setConfig: async () => {} },
      notify: { report: () => {} },
    };
    root((dispose) => {
      ends.push(dispose);
      definition!.setup(services, plugin);
    });
    const Page = view("Page", (h) => {
      const browserView = slots.list(Views).find((item) => item.id === "browser");
      const layer = slots.list(Layers).find((item) => item.id === "browser.pages");
      return h.div(
        browserView === undefined ? null : browserView.component(h, { props: { tab: "tab-1" } }),
        layer === undefined ? null : layer.component(h, { props: {} }),
      );
    });
    const element = document.createElement("div");
    document.body.append(element);
    shown.push(island(Page, {}, element));
    const input = await vi.waitFor(() => {
      const found = element.querySelector<HTMLInputElement>(".browser-address");
      expect(found).not.toBeNull();
      return found!;
    });
    const webview = await vi.waitFor(() => {
      const found = element.querySelector<HTMLElement>("webview");
      expect(found).not.toBeNull();
      return found!;
    });
    const send = attached(webview, url);
    send("dom-ready");
    return { input, send };
  };

  test("drops what was typed and not sent once the page goes elsewhere (Back, Forward, a link)", async () => {
    const { input, send } = await start("https://a.example/");
    await vi.waitFor(() => expect(input.value).toBe("https://a.example/"));
    input.value = "half an add";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    // A link in the page.
    send("did-navigate", { url: "https://b.example/" });
    await vi.waitFor(() => expect(input.value).toBe("https://b.example/"));
    // Back where it was typed over: what was typed is gone, not shown again.
    send("did-navigate", { url: "https://a.example/" });
    await vi.waitFor(() => expect(input.value).toBe("https://a.example/"));
  });

  test("keeps what is being typed while the page stays where it was typed over", async () => {
    const { input, send } = await start("https://a.example/");
    await vi.waitFor(() => expect(input.value).toBe("https://a.example/"));
    input.value = "half an add";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    send("did-navigate-in-page", { isMainFrame: true, url: "https://a.example/" });
    send("page-title-updated", { title: "A" });
    await Promise.resolve();
    await Promise.resolve();
    expect(input.value).toBe("half an add");
  });
});
