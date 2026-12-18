// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { ActionMenu, menuActions } from "@lemma/frame";
import type { MenuAction } from "@lemma/frame";
import { defineSlot, island, providePageSlots } from "@lemma/web";
import type { SlotItem, SlotsService } from "@lemma/web";

const Things = defineSlot<MenuAction<string>>("test.menu-things");

const islands: { readonly dispose: () => void }[] = [];
afterEach(() => {
  for (const each of islands.splice(0)) each.dispose();
  document.body.innerHTML = "";
  providePageSlots(undefined);
});

/** Slots holding `items` in `Things`, recording what fails. */
const slotsOf = (items: readonly SlotItem<MenuAction<string>>[]) => {
  const failed: [SlotItem<unknown>, string][] = [];
  const slots = {
    list: () => items,
    fail: (_slot: unknown, item: SlotItem<unknown>, error: unknown) => void failed.push([item, (error as Error).message]),
  } as unknown as SlotsService;
  providePageSlots(slots);
  return { slots, failed };
};

const action = (id: string, extra: Partial<MenuAction<string>> = {}): SlotItem<MenuAction<string>> => ({ id, label: () => id, run: () => {}, ...extra });
const thrower = (message: string) => () => {
  throw new Error(message);
};

describe("a menu of other plugins' actions", () => {
  test("leaves out one whose `when` throws, as its plugin's fault", async () => {
    const broken = action("broken", { when: thrower("no when") });
    const { slots, failed } = slotsOf([broken, action("fine")]);
    expect(menuActions<string, undefined>(slots, Things, "a").map((item) => item.id)).toEqual(["fine"]);
    await vi.waitFor(() => expect(failed).toEqual([[broken, "no when"]]));
  });

  test("draws the rest when one's label or confirm throws, and blames a run that throws or rejects", async () => {
    const badLabel = action("bad-label", { label: thrower("no label") });
    const badConfirm = action("bad-confirm", { confirm: thrower("no confirm") });
    const throws = action("throws", { run: thrower("no run") });
    // A run typed as returning nothing may still hand back a promise.
    const rejects = action("rejects", { run: () => Promise.reject(new Error("rejected")) });
    const { failed } = slotsOf([]);
    const close = vi.fn();
    const element = document.createElement("div");
    document.body.append(element);
    islands.push(island(ActionMenu, { subject: "a", control: undefined, slot: Things, actions: [badLabel, badConfirm, throws, rejects], close }, element));
    await vi.waitFor(() => expect([...element.querySelectorAll(".menu-label")].map((label) => label.textContent)).toEqual(["throws", "rejects"]));
    await vi.waitFor(() =>
      expect(failed).toEqual([
        [badLabel, "no label"],
        [badConfirm, "no confirm"],
      ]),
    );
    const [first, second] = element.querySelectorAll<HTMLButtonElement>(".menu-item");
    first!.click();
    second!.click();
    await vi.waitFor(() =>
      expect(failed.slice(2)).toEqual([
        [throws, "no run"],
        [rejects, "rejected"],
      ]),
    );
    expect(close).toHaveBeenCalledTimes(2);
  });
});
