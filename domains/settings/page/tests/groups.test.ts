// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { get, island, local, providePageSlots, set, state, view } from "@lemma/web";
import type { Slot, SlotItem, SlotsService } from "@lemma/web";
import { SettingsGroups } from "@lemma/settings";
import type { SettingsEntry, SettingsGroup } from "@lemma/settings";
import { Groups, groupsOf } from "../src/groups.ts";

const mounted: (() => void)[] = [];
const mount = (component: unknown) => {
  const element = document.createElement("div");
  document.body.append(element);
  mounted.push(island(component, {}, element).dispose);
  return element;
};
afterEach(() => {
  for (const dispose of mounted.splice(0)) dispose();
  document.body.innerHTML = "";
  providePageSlots(undefined);
});

/** The groups slot over a plain atom, leaving out what failed, as the page's slots do. */
const fakeSlots = (initial: readonly SlotItem<SettingsGroup>[]) => {
  const items = state(initial);
  const failed: { readonly id: string; readonly error: unknown }[] = [];
  const visible = () => get(items).filter((item) => !failed.some((failure) => failure.id === item.id));
  const service = {
    list: (slot: Slot<any>) => (slot === SettingsGroups ? visible() : []),
    fail: (_slot: Slot<unknown>, item: SlotItem<unknown>, error: unknown) => {
      failed.push({ id: item.id, error });
      set(items, (all) => [...all]);
    },
  } as unknown as SlotsService;
  return { service, failed, items };
};

const row = (label: string, fail = false): SettingsEntry => ({
  text: label,
  view: view(`Row:${label}`, (h, _props, model) => {
    if (fail) throw new Error(`${label} broke`);
    const drawn = local(model, "drawn", () => Math.random());
    return h.p.attr("data-drawn", String(get(drawn))).children(label);
  }),
});

const group = (id: string, title: string | undefined, entries: readonly SettingsEntry[]): SlotItem<SettingsGroup> => ({
  id,
  section: "general",
  ...(title === undefined ? {} : { title }),
  entries: () => entries,
});

const List = (slots: SlotsService) =>
  view("Groups", (h) =>
    h.div(
      Groups(
        h,
        groupsOf(
          slots.list(SettingsGroups).map((given) => ({ group: given, entries: given.entries })),
          "general",
        ),
      ),
    ),
  );

describe("settings groups", () => {
  test("merge by title, in order, each row drawn", async () => {
    const theme = row("Theme");
    const font = row("Font");
    const slots = fakeSlots([group("a", "Look", [theme]), group("b", undefined, [row("Plain")]), group("c", "Look", [font])]);
    providePageSlots(slots.service);
    const element = mount(List(slots.service));
    await vi.waitFor(() => expect(element.querySelectorAll(".settings-group")).toHaveLength(2));
    expect([...element.querySelectorAll(".settings-group-title")].map((title) => title.textContent)).toEqual(["Look"]);
    expect(element.querySelector(".settings-group .settings-rows")?.textContent).toBe("ThemeFont");
  });

  test("a row that throws fails its group as its plugin's, and the others keep their rows", async () => {
    const kept = row("Kept");
    const slots = fakeSlots([group("good", "Good", [kept]), group("bad", "Bad", [row("Broken", true)])]);
    providePageSlots(slots.service);
    const element = mount(List(slots.service));
    await vi.waitFor(() => expect(slots.failed.map((failure) => failure.id)).toEqual(["bad"]));
    await vi.waitFor(() => expect(element.querySelector(".settings-rows")?.textContent).toBe("Kept"));
    expect(element.querySelectorAll(".settings-group")).toHaveLength(1);
  });

  test("an entry given again keeps its row", async () => {
    const kept = group("a", "A", [row("Kept")]);
    const slots = fakeSlots([kept]);
    providePageSlots(slots.service);
    const element = mount(List(slots.service));
    await vi.waitFor(() => expect(element.querySelector("p[data-drawn]")).not.toBeNull());
    const first = element.querySelector("p[data-drawn]")!.getAttribute("data-drawn");
    set(slots.items, [group("z", "Z", [row("New")]), kept]);
    await vi.waitFor(() => expect(element.textContent).toBe("ZNewAKept"));
    const again = [...element.querySelectorAll("p[data-drawn]")].find((p) => p.textContent === "Kept")!.getAttribute("data-drawn");
    expect(again).toBe(first);
  });
});
