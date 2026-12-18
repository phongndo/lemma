// @vitest-environment happy-dom
import { BrowserHost } from "@effect/ui/html";
import { Effect, Fiber, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderInfo, SignIn } from "@lemma/llm";
import { ProviderPending, ProviderRowPart } from "@lemma/llm/web";
import type { ModelsService } from "@lemma/llm/web";
import { createDialogs, Layers } from "@lemma/frame";
import type { DialogsService } from "@lemma/frame";
import { DialogPart, MenuItemPart, PopoverPart } from "@lemma/look";
import type { DialogProps, MenuItemProps, PopoverProps } from "@lemma/look";
import { SettingsGroups } from "@lemma/settings";
import { ComposerNotices } from "@lemma/threads";
import { extendWebPlugin, get, providePageSlots, root, set, state, view } from "@lemma/web";
import type { Slot, SlotItem, SlotsService } from "@lemma/web";
import plugin from "../src/index.ts";

const deferred = <A>() => {
  let resolve!: (value: A) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

const running: Fiber.Fiber<unknown, unknown>[] = [];
const mount = (component: unknown) => {
  const element = document.createElement("div");
  document.body.append(element);
  running.push(Layer.launch(BrowserHost.mount(component as never, {} as never, element) as Layer.Layer<never>).pipe(Effect.runFork));
  return element;
};
const stops: (() => void)[] = [];

/**
 * Parts drawn plainly: a popover is its trigger and, unless it is disabled, its items at once; a menu item is a button;
 * a dialog a section, which gives focus back to nothing. And the plugin's own row.
 */
const withParts = (row: () => SlotItem<any> | undefined) => {
  const Popover = view<PopoverProps>("TestPopover", (h, props) =>
    h.div.class("popover").children(
      h.button
        .attrs({ type: "button", "aria-label": props.label })
        .prop("disabled", props.disabled === true)
        .children(props.trigger),
      props.disabled === true ? null : props.children(h, () => {}),
    ),
  );
  const MenuItem = view<MenuItemProps>("TestMenuItem", (h, props) =>
    h.button
      .attr("role", "menuitem")
      .on("click", () => (props.close(), props.run(), undefined))
      .children(props.label),
  );
  const Dialog = view<DialogProps>("TestDialog", (h, props) =>
    h.section.class("dialog", props.class).children(props.title ?? null, props.children, props.footer ?? null),
  );
  const parts = new Map<string, SlotItem<any>>([
    [PopoverPart.name, { id: "popover", component: Popover }],
    [MenuItemPart.name, { id: "menu-item", component: MenuItem }],
    [DialogPart.name, { id: "dialog", component: Dialog }],
  ]);
  const first = (slot: Slot<any>) => (slot.name === ProviderRowPart.name ? row() : parts.get(slot.name));
  providePageSlots({ list: (slot: Slot<any>) => (first(slot) === undefined ? [] : [first(slot)!]), first, fail: () => undefined } as unknown as SlotsService);
};

afterEach(async () => {
  for (const fiber of running.splice(0)) await Effect.runPromise(Fiber.interrupt(fiber));
  for (const stop of stops.splice(0)) stop();
  document.body.innerHTML = "";
  providePageSlots(undefined);
});

const keyOnly = (patch: Partial<ProviderInfo>): ProviderInfo => ({
  id: "ollama",
  name: "Ollama",
  configured: false,
  custom: true,
  auth: [{ type: "api_key", name: "API key", interactive: true }],
  ...patch,
});

/** Runs the plugin's setup over fakes: a login waits for the test (`logins`), and the host's sign-ins are `signIns`. */
const start = (initial: readonly ProviderInfo[] = []) => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const added = new Map<string, any>();
  const providers = state<readonly ProviderInfo[]>(initial);
  const signIns = state<readonly SignIn[]>([]);
  const loggingIn = state<string | undefined>(undefined);
  const logins: { readonly provider: string; readonly reply: ReturnType<typeof deferred<boolean>> }[] = [];
  /** Answered steps, by provider and seq: a second answer to one is refused, as the host refuses it. */
  const answered = new Set<string>();
  const report = vi.fn();
  const toast = vi.fn(() => 0);
  let refuseAnswers: Error | undefined;
  const models = {
    providers: () => get(providers),
    providersLoaded: () => true,
    models: () => [],
    modelsLoaded: () => true,
    configured: () => get(providers).some((provider) => provider.configured),
    loggingIn: () => get(loggingIn),
    login: (provider: ProviderInfo) => {
      if (get(loggingIn) !== undefined) return Promise.resolve(false);
      set(loggingIn, provider.id);
      const reply = deferred<boolean>();
      logins.push({ provider: provider.id, reply });
      return reply.promise.finally(() => set(loggingIn, undefined));
    },
    signIns: () => get(signIns),
    answerSignIn: vi.fn(async (signIn: SignIn) => {
      await Promise.resolve();
      if (refuseAnswers !== undefined) throw refuseAnswers;
      const key = `${signIn.provider} ${signIn.seq}`;
      if (answered.has(key)) throw new Error("NotAsked");
      answered.add(key);
    }),
    cancelLogin: vi.fn(async () => true),
    logout: vi.fn(async () => {}),
    addCustom: vi.fn(async () => {
      const made = keyOnly({});
      set(providers, (all) => [...all, made]);
      return made;
    }),
    removeCustom: vi.fn(async () => {}),
    setLogo: vi.fn(async () => {}),
    refresh: async () => {},
  } as unknown as ModelsService;
  // The frame's own dialogs, made under the plugin's owner below, as the frame's plugin makes them under its own.
  let dialogs!: DialogsService;
  const services = {
    get dialogs() {
      return dialogs;
    },
    models,
    settings: { section: () => "providers", open: () => {}, params: () => ({}), setParams: () => {} },
    slots: { add: (slot: Slot<any>, item: any) => (added.set(`${slot.name}:${item.id}`, item), () => {}) },
    notify: { report, toast, dismiss: () => {} },
    webPlugins: { list: () => [], setConfig: async () => {} },
  };
  const context = {
    id: "llm.providers",
    config: {},
    onCleanup: () => {},
    after: (ms: number, fn: () => unknown) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    action:
      (_name: string, fn: (...args: any[]) => unknown) =>
      (...args: any[]) =>
        void (async () => fn(...args))().catch(report),
  };
  withParts(() => added.get(`${ProviderRowPart.name}:providers.row`));
  root((dispose) => {
    stops.push(dispose);
    dialogs = createDialogs();
    definition.setup(services, context);
  });
  /** Every provider's row, as Settings › Providers lists them. */
  const rows = view("Rows", (h) =>
    h.div(
      [...added.entries()]
        .filter(([key]) => key.startsWith(`${SettingsGroups.name}:providers.`))
        .flatMap(([, group]) => group.entries() as { readonly view: any }[])
        .map((entry, index) => entry.view(h, { key: String(index), props: {} })) as never,
    ),
  );
  const layer = (id: string) => mount(added.get(`${Layers.name}:${id}`).component);
  const signIn = (patch: Partial<SignIn> & Pick<SignIn, "step">): SignIn => ({ provider: "ollama", method: "api_key", seq: 1, startedAt: 10, ...patch });
  return {
    added,
    providers,
    signIns,
    dialogs,
    /** The dialog that shows now. */
    current: () => dialogs.current(),
    logins,
    models,
    report,
    toast,
    rows,
    layer,
    signIn,
    refuse: (error: Error | undefined) => void (refuseAnswers = error),
  };
};

const type = (input: HTMLInputElement | HTMLTextAreaElement, text: string) => {
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const submit = (form: HTMLFormElement) => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
/** What `find` finds, or a throw that has `vi.waitFor` try again. */
const present = <A>(find: () => A | null | undefined): A => {
  const found = find();
  if (found === null || found === undefined) throw new Error("Not drawn yet");
  return found;
};
const button = (element: HTMLElement, text: string) => [...element.querySelectorAll<HTMLButtonElement>("button")].find((each) => each.textContent === text);
/** Lets the work a settled call started run: its continuations, and the draw they cause, are microtasks. */
const microtasks = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** Adds Ollama in the custom provider dialog, with `key`. */
const addCustom = async (page: ReturnType<typeof start>, key: string) => {
  const rows = mount(page.rows);
  await vi.waitFor(() => expect(button(rows, "Add")).toBeDefined());
  button(rows, "Add")!.click();
  expect(page.current()).toBe("providers.custom");
  const dialog = page.layer("providers.custom");
  const form = await vi.waitFor(() => present(() => dialog.querySelector<HTMLFormElement>("form.custom-provider-form")));
  const inputs = [...form.querySelectorAll<HTMLInputElement>("input.field")];
  type(inputs[0]!, "Ollama");
  type(inputs[1]!, "http://localhost:11434/v1");
  type(inputs[2]!, "qwen3:8b");
  type(inputs[3]!, key);
  await vi.waitFor(() => expect(button(dialog, "Add provider")?.disabled).toBe(false));
  submit(form);
  return dialog;
};

describe("a key typed with a new custom provider", () => {
  beforeEach(() => vi.useRealTimers());

  it("goes when its sign-in never starts, so a later sign-in asks for a key", async () => {
    const page = start();
    // The host refuses the login the new provider's key was for.
    const failing = vi.spyOn(page.models, "login").mockResolvedValueOnce(false);
    await addCustom(page, "sk-typed");
    await vi.waitFor(() => expect(failing).toHaveBeenCalledTimes(1));
    // Added all the same: its dialog closes.
    await vi.waitFor(() => expect(page.current()).toBeUndefined());
    failing.mockRestore();
    // Later, connected by hand with a key.
    const rows = mount(page.rows);
    await vi.waitFor(() => expect(button(rows, "Paste an API key")).toBeDefined());
    button(rows, "Paste an API key")!.click();
    await vi.waitFor(() => expect(page.logins.length).toBe(1));
    set(page.signIns, [page.signIn({ step: { type: "key", label: "Ollama API key" } })]);
    const dialog = page.layer("providers.connect");
    await vi.waitFor(() => expect(dialog.querySelector("#connect-key")).not.toBeNull());
    expect(page.models.answerSignIn).not.toHaveBeenCalled();
  });

  it("answers its own sign-in, showing no dialog, and leaves a refused key to the dialog", async () => {
    const page = start();
    const dialog = page.layer("providers.connect");
    await addCustom(page, "sk-typed");
    await vi.waitFor(() => expect(page.logins.length).toBe(1));
    set(page.signIns, [page.signIn({ step: { type: "key", label: "Ollama API key" } })]);
    await vi.waitFor(() => expect(page.models.answerSignIn).toHaveBeenCalledTimes(1));
    expect(vi.mocked(page.models.answerSignIn).mock.calls[0]![1]).toBe("sk-typed");
    // The host checks it, then refuses it: the connect dialog asks for another.
    set(page.signIns, [page.signIn({ seq: 2, step: { type: "working", message: "Checking the key" } })]);
    await microtasks();
    expect(dialog.querySelector(".connect")).toBeNull();
    set(page.signIns, [page.signIn({ seq: 3, step: { type: "key", label: "Ollama API key", problem: "Unauthorized" } })]);
    await vi.waitFor(() => expect(dialog.querySelector(".connect-problem")?.textContent).toBe("Unauthorized"));
    expect(page.current()).toBe("providers.connect");
    expect(page.models.answerSignIn).toHaveBeenCalledTimes(1);
  });
});

describe("a sign-in another client started", () => {
  const copilot = {
    id: "github-copilot",
    name: "GitHub Copilot",
    configured: false,
    custom: false,
    auth: [{ type: "oauth", name: "GitHub Copilot", interactive: true }],
  } as ProviderInfo;
  /** A device code from the CLI or another tab, which waits for the person. */
  const deviceCode = {
    provider: "github-copilot",
    method: "oauth",
    seq: 1,
    startedAt: 5,
    step: { type: "code", code: "ABCD-1234", url: "https://github.com/login/device" },
  } as SignIn;

  it("leaves the dialog showing, and what is typed in it, alone", async () => {
    const page = start([copilot]);
    const rows = mount(page.rows);
    await vi.waitFor(() => expect(button(rows, "Add")).toBeDefined());
    button(rows, "Add")!.click();
    const dialog = page.layer("providers.custom");
    const form = await vi.waitFor(() => present(() => dialog.querySelector<HTMLFormElement>("form.custom-provider-form")));
    type(form.querySelector<HTMLInputElement>("input.field")!, "My gateway");
    await microtasks();
    set(page.signIns, [deviceCode]);
    await microtasks();
    expect(page.current()).toBe("providers.custom");
    expect(form.isConnected).toBe(true);
    expect(form.querySelector<HTMLInputElement>("input.field")!.value).toBe("My gateway");
  });

  it("lets another dialog open while it waits", async () => {
    const page = start([copilot]);
    set(page.signIns, [deviceCode]);
    await microtasks();
    expect(page.current()).toBeUndefined();
    page.dialogs.open("palette");
    await microtasks();
    expect(page.current()).toBe("palette");
  });

  it("shows as a notice that opens it, and closing it leaves the sign-in running", async () => {
    const page = start([copilot]);
    const notice = mount(page.added.get(`${ComposerNotices.name}:providers.sign-ins`).component);
    const dialog = page.layer("providers.connect");
    set(page.signIns, [deviceCode]);
    await vi.waitFor(() => expect(notice.textContent).toContain("GitHub Copilot"));
    button(notice, "Open")!.click();
    await vi.waitFor(() => expect(dialog.textContent).toContain("ABCD-1234"));
    expect(page.current()).toBe("providers.connect");
    // The notice goes while its dialog shows.
    await vi.waitFor(() => expect(notice.textContent).not.toContain("GitHub Copilot"));
    button(dialog, "Close")!.click();
    await vi.waitFor(() => expect(dialog.querySelector(".connect")).toBeNull());
    expect(page.current()).toBeUndefined();
    expect(page.models.cancelLogin).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(notice.textContent).toContain("GitHub Copilot"));
  });

  it("is dismissed from the notice without cancelling it on the host", async () => {
    const page = start([copilot]);
    const notice = mount(page.added.get(`${ComposerNotices.name}:providers.sign-ins`).component);
    set(page.signIns, [deviceCode]);
    await vi.waitFor(() => expect(notice.textContent).toContain("GitHub Copilot"));
    notice.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')!.click();
    await vi.waitFor(() => expect(notice.textContent).not.toContain("GitHub Copilot"));
    expect(page.models.cancelLogin).not.toHaveBeenCalled();
    // A later sign-in to it shows again.
    set(page.signIns, [{ ...deviceCode, startedAt: 6 }]);
    await vi.waitFor(() => expect(notice.textContent).toContain("GitHub Copilot"));
  });

  it("is cancelled on the host from its dialog's Cancel sign-in", async () => {
    const page = start([copilot]);
    const notice = mount(page.added.get(`${ComposerNotices.name}:providers.sign-ins`).component);
    const dialog = page.layer("providers.connect");
    set(page.signIns, [deviceCode]);
    await vi.waitFor(() => expect(button(notice, "Open")).toBeDefined());
    button(notice, "Open")!.click();
    await vi.waitFor(() => expect(button(dialog, "Cancel sign-in")).toBeDefined());
    button(dialog, "Cancel sign-in")!.click();
    await vi.waitFor(() => expect(page.models.cancelLogin).toHaveBeenCalledWith(copilot));
    await vi.waitFor(() => expect(dialog.querySelector(".connect")).toBeNull());
    expect(page.current()).toBeUndefined();
  });

  it("closes its dialog as it ends, and only its own opening", async () => {
    const page = start([copilot]);
    const notice = mount(page.added.get(`${ComposerNotices.name}:providers.sign-ins`).component);
    set(page.signIns, [deviceCode]);
    await vi.waitFor(() => expect(button(notice, "Open")).toBeDefined());
    button(notice, "Open")!.click();
    expect(page.current()).toBe("providers.connect");
    // Another dialog takes its place, then the sign-in ends: that one stays.
    page.dialogs.open("palette");
    set(page.signIns, []);
    await microtasks();
    expect(page.current()).toBe("palette");
  });
});

describe("this page's own sign-in", () => {
  it("opens its dialog over the one showing, and does not take it back from a dialog opened since", async () => {
    const page = start([keyOnly({ custom: false })]);
    const rows = mount(page.rows);
    const notice = mount(page.added.get(`${ComposerNotices.name}:providers.sign-ins`).component);
    page.dialogs.open("other");
    const connect = await vi.waitFor(() => present(() => rows.querySelector<HTMLButtonElement>('[aria-label="Connect Ollama"]')));
    connect.click();
    expect(page.current()).toBe("providers.connect");
    await vi.waitFor(() => expect(page.logins.length).toBe(1));
    set(page.signIns, [page.signIn({ step: { type: "key", label: "Ollama API key" } })]);
    page.dialogs.open("palette");
    await microtasks();
    expect(page.current()).toBe("palette");
    // Its notice opens it again.
    await vi.waitFor(() => expect(button(notice, "Open")).toBeDefined());
    button(notice, "Open")!.click();
    expect(page.current()).toBe("providers.connect");
  });
});

describe("a sign-in's fields", () => {
  /** Starts Ollama's sign-in by hand, its step `step`, and draws the connect dialog. */
  const asking = async (step: SignIn["step"]) => {
    const page = start([keyOnly({})]);
    const rows = mount(page.rows);
    await vi.waitFor(() => expect(button(rows, "Paste an API key")).toBeDefined());
    button(rows, "Paste an API key")!.click();
    await vi.waitFor(() => expect(page.logins.length).toBe(1));
    set(page.signIns, [page.signIn({ step })]);
    const dialog = page.layer("providers.connect");
    await vi.waitFor(() => expect(dialog.querySelector(".connect form, .connect-choices")).not.toBeNull());
    return { page, dialog };
  };

  it("sends a key once when Enter is pressed twice, with no word that the sign-in moved on", async () => {
    const { page, dialog } = await asking({ type: "key", label: "Ollama API key" });
    type(dialog.querySelector<HTMLInputElement>("#connect-key")!, "sk-new");
    await vi.waitFor(() => expect(button(dialog, "Save")?.disabled).toBe(false));
    const form = dialog.querySelector<HTMLFormElement>("form.connect-question")!;
    submit(form);
    submit(form);
    await microtasks();
    expect(page.models.answerSignIn).toHaveBeenCalledTimes(1);
    expect(page.report).not.toHaveBeenCalled();
  });

  it("sends a text answer once when Enter is pressed twice", async () => {
    const { page, dialog } = await asking({ type: "text", title: "Which domain?" });
    type(dialog.querySelector<HTMLInputElement>("#connect-text")!, "github.com");
    const form = dialog.querySelector<HTMLFormElement>("form.connect-question")!;
    submit(form);
    submit(form);
    await microtasks();
    expect(page.models.answerSignIn).toHaveBeenCalledTimes(1);
    expect(page.report).not.toHaveBeenCalled();
  });

  it("sends a choice once when it is clicked twice", async () => {
    const { page, dialog } = await asking({ type: "choice", title: "Which account?", options: [{ value: "a", label: "Work" }] });
    const choice = dialog.querySelector<HTMLButtonElement>(".connect-choice")!;
    choice.click();
    choice.click();
    await microtasks();
    expect(page.models.answerSignIn).toHaveBeenCalledTimes(1);
    expect(page.report).not.toHaveBeenCalled();
  });

  it("takes a key again when sending it failed", async () => {
    const { page, dialog } = await asking({ type: "key", label: "Ollama API key" });
    page.refuse(new Error("The connection dropped"));
    type(dialog.querySelector<HTMLInputElement>("#connect-key")!, "sk-new");
    await vi.waitFor(() => expect(button(dialog, "Save")?.disabled).toBe(false));
    submit(dialog.querySelector<HTMLFormElement>("form.connect-question")!);
    await vi.waitFor(() => expect(page.report).toHaveBeenCalledTimes(1));
    page.refuse(undefined);
    await vi.waitFor(() => expect(button(dialog, "Save")?.disabled).toBe(false));
    submit(dialog.querySelector<HTMLFormElement>("form.connect-question")!);
    await vi.waitFor(() => expect(page.models.answerSignIn).toHaveBeenCalledTimes(2));
    await microtasks();
    expect(page.report).toHaveBeenCalledTimes(1);
  });

  it("says under the pasted address why it did not finish the sign-in", async () => {
    const { page, dialog } = await asking({ type: "browser", url: "https://example.com/authorize", paste: { placeholder: "http://localhost:1455/…" } });
    page.refuse(new Error("That address is not a sign-in's"));
    const paste = dialog.querySelector<HTMLElement>(".connect-paste")!;
    type(paste.querySelector("input")!, "http://localhost:1455/callback?code=x");
    await vi.waitFor(() => expect(paste.querySelector<HTMLButtonElement>("button")!.disabled).toBe(false));
    submit(paste.querySelector("form")!);
    await vi.waitFor(() => expect(paste.querySelector('[role="alert"]')?.textContent).toBe("That address is not a sign-in's"));
    expect(page.report).not.toHaveBeenCalled();
  });
});

describe("focus after a sign-in", () => {
  it("goes back to its row's button when it ended with focus on nothing", async () => {
    const page = start([keyOnly({ custom: false })]);
    const rows = mount(page.rows);
    const dialog = page.layer("providers.connect");
    const connect = await vi.waitFor(() => present(() => rows.querySelector<HTMLButtonElement>('[aria-label="Connect Ollama"]')));
    connect.focus();
    connect.click();
    await vi.waitFor(() => expect(page.logins.length).toBe(1));
    set(page.signIns, [page.signIn({ step: { type: "key", label: "Ollama API key" } })]);
    const input = await vi.waitFor(() => present(() => dialog.querySelector<HTMLInputElement>("#connect-key")));
    input.focus();
    expect(document.activeElement).toBe(input);
    // It fails on the host, then the call ends.
    set(page.signIns, [page.signIn({ step: { type: "key", label: "Ollama API key" }, ended: { outcome: "failed", message: "Refused" } })]);
    page.logins[0]!.reply.resolve(false);
    await vi.waitFor(() => expect(dialog.querySelector(".connect")).toBeNull());
    // The plain dialog here gives focus back to nothing: the row takes it.
    await vi.waitFor(() => expect(document.activeElement).toBe(rows.querySelector('[aria-label="Connect Ollama"]')));
  });

  it("goes to the connected row's first button when the sign-in is listed ended after its call returned", async () => {
    const page = start([keyOnly({ custom: false })]);
    const rows = mount(page.rows);
    const dialog = page.layer("providers.connect");
    const connect = await vi.waitFor(() => present(() => rows.querySelector<HTMLButtonElement>('[aria-label="Connect Ollama"]')));
    connect.click();
    await vi.waitFor(() => expect(page.logins.length).toBe(1));
    set(page.signIns, [page.signIn({ step: { type: "key", label: "Ollama API key" } })]);
    const input = await vi.waitFor(() => present(() => dialog.querySelector<HTMLInputElement>("#connect-key")));
    input.focus();
    // The host takes the key and lists the provider connected; the call returns before it lists the sign-in ended.
    const checking = page.signIn({ seq: 2, step: { type: "working", message: "Checking the key" } });
    set(page.signIns, [checking]);
    set(page.providers, [keyOnly({ custom: false, configured: true, source: "stored" })]);
    page.logins[0]!.reply.resolve(true);
    await vi.waitFor(() => expect(dialog.querySelector(".connect")).toBeNull());
    set(page.signIns, [{ ...checking, ended: { outcome: "signed-in" } }]);
    // Its row is in Connected now: its first button is Manage, once the sign-in no longer runs.
    await vi.waitFor(() => expect(document.activeElement).toBe(rows.querySelector('[aria-label="Ollama options"]')));
  });
});

describe("a custom provider the host lists late", () => {
  it("counts as added: its dialog closes with no error, and nothing asks to add it again", async () => {
    const page = start();
    vi.mocked(page.models.addCustom).mockRejectedValueOnce(new ProviderPending("ollama", "Ollama"));
    const dialog = await addCustom(page, "sk-typed");
    await vi.waitFor(() => expect(page.current()).toBeUndefined());
    expect(dialog.querySelector(".custom-provider-form")).toBeNull();
    expect(page.report).not.toHaveBeenCalled();
    // Its key waits for no sign-in: the toast says to connect it once it shows.
    expect(page.logins).toEqual([]);
    expect(page.toast).toHaveBeenCalledWith({ level: "info", message: "Saved Ollama. It shows once the host lists it: connect it with its key then." });
  });
});

describe("removing a custom provider", () => {
  it("leaves its key to the host's removal, which says when it failed", async () => {
    const page = start([keyOnly({ configured: true, source: "stored" })]);
    const failure = new Error("Could not forget the ollama key: The store is locked");
    vi.mocked(page.models.removeCustom).mockRejectedValueOnce(failure);
    const rows = mount(page.rows);
    await vi.waitFor(() => expect(button(rows, "Remove provider")).toBeDefined());
    button(rows, "Remove provider")!.click();
    await vi.waitFor(() => expect(page.report).toHaveBeenCalledWith(failure, "Could not remove Ollama"));
    // A logout of its own first would leave the provider keyless where its removal failed, or the key where it worked.
    expect(page.models.logout).not.toHaveBeenCalled();
    expect(page.models.removeCustom).toHaveBeenCalledTimes(1);
  });
});

describe("the logout dialog", () => {
  it("closes when its provider goes", async () => {
    const page = start([keyOnly({ configured: true, source: "stored" })]);
    const rows = mount(page.rows);
    const dialog = page.layer("providers.logout");
    await vi.waitFor(() => expect(button(rows, "Log out")).toBeDefined());
    button(rows, "Log out")!.click();
    await vi.waitFor(() => expect(dialog.querySelector(".dialog")).not.toBeNull());
    expect(page.current()).toBe("providers.logout");
    // Removed from another client.
    set(page.providers, []);
    await vi.waitFor(() => expect(dialog.querySelector(".dialog")).toBeNull());
    expect(page.current()).toBeUndefined();
  });

  it("logs out of the provider as it is listed now", async () => {
    const page = start([keyOnly({ configured: true, source: "stored" })]);
    const rows = mount(page.rows);
    const dialog = page.layer("providers.logout");
    await vi.waitFor(() => expect(button(rows, "Log out")).toBeDefined());
    button(rows, "Log out")!.click();
    await vi.waitFor(() => expect(dialog.querySelector(".dialog")).not.toBeNull());
    const renamed = keyOnly({ configured: true, source: "stored", name: "Local Ollama" });
    set(page.providers, [renamed]);
    await vi.waitFor(() => expect(dialog.textContent).toContain("Log out of Local Ollama?"));
    dialog.querySelector<HTMLButtonElement>(".button-danger")!.click();
    await vi.waitFor(() => expect(page.models.logout).toHaveBeenCalledWith(renamed));
    expect(page.current()).toBeUndefined();
  });
});
