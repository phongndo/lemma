// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { island, providePageSlots, signal, view } from "@lemma/web";
import type { Island, Slot, SlotsService } from "@lemma/web";
import { SettingRowPart } from "@lemma/look";
import type { AppearanceSettings, Field, Look } from "@lemma/look";
import { FontSetting, ThemeCards } from "../src/views.ts";
import type { Choices, Deps } from "../src/views.ts";

/** The setting row, drawn plainly: what the kit would draw around the control. */
const Row = view<{ readonly description?: string; readonly children: unknown }>("Row", (h, props) =>
  h.div.class("row").children(h.p.class("desc").children(props.description ?? ""), props.children as never),
);
// One item, the same each time: a part's drawing is keyed by its item.
const row = { id: "row", component: Row };
const slots = {
  list: () => [],
  first: (slot: Slot<any>) => (slot.name === SettingRowPart.name ? row : undefined),
  fail: (_slot: unknown, _item: unknown, error: unknown) => {
    throw error;
  },
} as unknown as SlotsService;

const theme = (id: string, title: string) => ({ id, title, scheme: "light" as const, colors: {} }) as unknown as Choices["themes"][number];
const depsOf = (choices: Choices) => {
  const [settings, setSettings] = signal<AppearanceSettings>({});
  const written: [Field, string | undefined][] = [];
  const deps: Deps = {
    settings,
    set: (field, value) => {
      written.push([field, value]);
      setSettings((now) => ({ ...now, [field]: value }));
    },
    choices: () => choices,
    look: () => ({ scheme: "light", missing: [] }) as unknown as Look,
    fontShows: () => true,
  };
  return { deps, written };
};

const drawn: Island<any>[] = [];
const mount = <P>(component: unknown, props: P) => {
  const element = document.createElement("div");
  document.body.append(element);
  const made = island(component, props, element);
  drawn.push(made);
  return Object.assign(element, { update: made.update });
};
afterEach(() => {
  for (const made of drawn.splice(0)) made.dispose();
  document.body.innerHTML = "";
  providePageSlots(undefined);
});

describe("appearance page", () => {
  test("a custom font keeps what is typed, and sets it as the field is left", async () => {
    providePageSlots(slots);
    const { deps, written } = depsOf({ themes: [], accents: [], fonts: [] });
    const element = mount(FontSetting, { deps, kind: "ui", title: "Interface", description: "" });
    await vi.waitFor(() => expect(element.querySelector("select")).not.toBeNull());
    const select = element.querySelector("select")!;
    select.value = "\0custom";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(element.querySelector("input.field")).not.toBeNull());
    const input = element.querySelector<HTMLInputElement>("input.field")!;
    await vi.waitFor(() => expect(document.activeElement).toBe(input));
    input.value = "Iosevka, monospace";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    // Drawn again: what is typed stays.
    element.update({ deps, kind: "ui", title: "Interface", description: "again" });
    await vi.waitFor(() => expect(element.querySelector(".desc")?.textContent).toBe("again"));
    expect(element.querySelector("input.field")).toBe(input);
    expect(input.value).toBe("Iosevka, monospace");
    input.dispatchEvent(new Event("blur"));
    expect(written).toEqual([["font", "Iosevka, monospace"]]);
  });

  test("theme cards are one Tab stop, and the arrows pick the next theme", async () => {
    providePageSlots(slots);
    const { deps, written } = depsOf({ themes: [theme("paper", "Paper"), theme("sand", "Sand")], accents: [], fonts: [] });
    const element = mount(ThemeCards, { deps, scheme: "light" });
    await vi.waitFor(() => expect(element.querySelectorAll(".theme-card").length).toBe(2));
    const cards = [...element.querySelectorAll<HTMLElement>(".theme-card")];
    expect(cards.map((card) => card.getAttribute("tabindex"))).toEqual(["0", "-1"]);
    cards[0]!.focus();
    const key = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
    cards[0]!.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
    expect(written).toEqual([["lightTheme", "sand"]]);
  });
});
