// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import type { InteractionAnswer, InteractionRequest } from "@lemma/contracts";
import { DialogPart } from "@lemma/look";
import type { DialogProps } from "@lemma/look";
import { get, island, providePageSlots, set, state, view } from "@lemma/web";
import type { InteractionsService, QuestionState, Slot, SlotItem, SlotsService } from "@lemma/web";
import { InteractionModal } from "../src/questions.ts";

const islands: { readonly dispose: () => void }[] = [];
afterEach(() => {
  for (const each of islands.splice(0)) each.dispose();
  document.body.innerHTML = "";
  providePageSlots(undefined);
});

/** A dialog drawn in place: its title, body, and footer. */
const PlainDialog = view<DialogProps>("PlainDialog", (h, props) => h.div.class("dialog").children(h.h2(props.title), props.children, props.footer));

/** The page's slots, holding only the dialog part. */
const pageSlots = (): SlotsService => {
  const dialog: readonly SlotItem<any>[] = [{ id: "dialog", component: PlainDialog }];
  const items = (slot: Slot<any>): readonly SlotItem<any>[] => (slot === DialogPart ? dialog : []);
  return { list: items, first: (slot: Slot<any>) => items(slot)[0], fail: () => {} } as unknown as SlotsService;
};

/** The runtime's questions as a test drives them: a reply is taken at once, or (`held`) waits for `take` or `refuse`. */
const questions = (initial: readonly InteractionRequest[], options: { readonly held?: boolean } = {}) => {
  const open = state(initial);
  const states = state<ReadonlyMap<string, QuestionState>>(new Map());
  const answers: { readonly id: string; readonly answer: InteractionAnswer }[] = [];
  const mark = (id: string, next: QuestionState) => set(states, (all) => new Map([...all, [id, next]]));
  const take = (id: string) => set(open, (all) => all.filter((request) => request.id !== id));
  const reply = (id: string, sent: QuestionState) => {
    if (options.held === true) mark(id, sent);
    else take(id);
  };
  const service: InteractionsService = {
    open: () => get(open),
    loaded: () => true,
    state: (id) => get(states).get(id) ?? { _tag: "Open" },
    answer: (id, answer) => {
      answers.push({ id, answer });
      reply(id, { _tag: "Answering", answer });
    },
    dismiss: (id) => reply(id, { _tag: "Dismissing" }),
    claim: () => () => {},
    claimed: () => false,
  };
  return { service, answers, take, refuse: (id: string, error: string) => mark(id, { _tag: "Failed", error }) };
};

const draw = (interactions: InteractionsService) => {
  providePageSlots(pageSlots());
  const element = document.createElement("div");
  document.body.append(element);
  islands.push(island(InteractionModal(interactions), {}, element));
  return element;
};

const ask = (id: string, title: string): InteractionRequest => ({ id, type: "ask", title }) as InteractionRequest;

describe("the questions' dialog", () => {
  test("asks the oldest question, and the next one starts afresh", async () => {
    const { service, answers } = questions([ask("1", "API key"), ask("2", "Another key")]);
    const element = draw(service);
    await vi.waitFor(() => expect(element.querySelector("h2")?.textContent).toBe("API key"));
    const input = element.querySelector<HTMLInputElement>("input.field")!;
    const submit = () => [...element.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Submit")!;
    expect(submit().disabled).toBe(true);
    input.value = "sk-1";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(submit().disabled).toBe(false));
    // The field is the same one as it draws again: what is typed stays.
    expect(element.querySelector("input.field")).toBe(input);
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(answers).toEqual([{ id: "1", answer: { type: "ask", value: "sk-1" } }]);
    await vi.waitFor(() => expect(element.querySelector("h2")?.textContent).toBe("Another key"));
    expect(element.querySelector<HTMLInputElement>("input.field")!.value).toBe("");
    expect(submit().disabled).toBe(true);
  });

  test("a choice answers with its value", async () => {
    const select = {
      id: "3",
      type: "select",
      title: "Pick one",
      options: [
        { value: "a", label: "First" },
        { value: "b", label: "Second", description: "The other one" },
      ],
    } as InteractionRequest;
    const { service, answers } = questions([select]);
    const element = draw(service);
    await vi.waitFor(() => expect(element.querySelectorAll(".choice").length).toBe(2));
    expect(element.querySelector(".choice")?.hasAttribute("data-autofocus")).toBe(true);
    expect(element.querySelectorAll(".choice")[1]?.querySelector(".choice-desc")?.textContent).toBe("The other one");
    element.querySelectorAll<HTMLButtonElement>(".choice")[1]!.click();
    expect(answers).toEqual([{ id: "3", answer: { type: "select", value: "b" } }]);
    await vi.waitFor(() => expect(element.querySelector(".dialog")).toBeNull());
  });

  test("shows a question pending until the host takes its answer, and why the host refused one", async () => {
    const confirm = (id: string, title: string) => ({ id, type: "confirm", title }) as InteractionRequest;
    const { service, answers, take, refuse } = questions([confirm("1", "Run it?"), confirm("2", "And this?")], { held: true });
    const element = draw(service);
    const button = (label: string) => [...element.querySelectorAll<HTMLButtonElement>("button")].find((each) => each.textContent === label)!;
    const status = () => element.querySelector(".question-status")?.textContent;
    await vi.waitFor(() => expect(element.querySelector("h2")?.textContent).toBe("Run it?"));
    button("Yes").click();
    // Sent and not yet taken: the question stays, pending, and takes no second answer.
    await vi.waitFor(() => expect(status()).toBe("Sending…"));
    expect(button("No").getAttribute("aria-disabled")).toBe("true");
    button("No").click();
    expect(answers).toEqual([{ id: "1", answer: { type: "confirm", value: true } }]);
    refuse("1", "The host is gone");
    await vi.waitFor(() => expect(status()).toBe("The host is gone"));
    expect(button("No").hasAttribute("aria-disabled")).toBe(false);
    button("No").click();
    await vi.waitFor(() => expect(status()).toBe("Sending…"));
    take("1");
    await vi.waitFor(() => expect(element.querySelector("h2")?.textContent).toBe("And this?"));
    expect(status()).toBeUndefined();
  });
});
