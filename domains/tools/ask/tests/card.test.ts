// @vitest-environment happy-dom
import { BrowserHost } from "@effect/ui/html";
import { Effect, Fiber, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeAsking } from "../src/asking.ts";
import { QuestionCard } from "../src/card.ts";

const running: Fiber.Fiber<unknown, unknown>[] = [];
const mount = (component: unknown, props: unknown) => {
  const element = document.createElement("div");
  document.body.append(element);
  running.push(Layer.launch(BrowserHost.mount(component as never, props as never, element) as Layer.Layer<never>).pipe(Effect.runFork));
  return element;
};
afterEach(async () => {
  for (const fiber of running.splice(0)) await Effect.runPromise(Fiber.interrupt(fiber));
  document.body.innerHTML = "";
});

const asking = () =>
  makeAsking(
    {
      sessionId: "s",
      toolCallId: "c",
      at: 0,
      questions: [
        { header: "Storage", question: "Where?", options: [{ label: "Disk (Recommended)" }, { label: "Memory", description: "Gone on restart" }] },
        { header: "Auth", question: "How?", options: [{ label: "Token" }, { label: "None" }] },
      ],
    },
    { submit: async () => {} },
  );

const key = (target: Element, key: string) => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

describe("the question card", () => {
  it("draws a call's questions as tabs and options, picked by a digit", async () => {
    const card = asking();
    const element = mount(QuestionCard, { asking: card, release: () => {}, focusComposer: () => {} });
    await vi.waitFor(() => expect(element.querySelectorAll(".ask-option")).toHaveLength(2));
    const tabs = [...element.querySelectorAll(".ask-tab")];
    expect(tabs.map((tab) => [tab.textContent, tab.getAttribute("aria-selected"), tab.getAttribute("data-done")])).toEqual([
      ["Storage", "true", "false"],
      ["Auth", "false", "false"],
      ["Review", "false", null],
    ]);
    const [first, second] = [...element.querySelectorAll(".ask-option")];
    expect(first!.getAttribute("role")).toBe("radio");
    expect(first!.querySelector(".ask-recommended")?.textContent).toBe("Recommended");
    expect(second!.getAttribute("title")).toBe("Gone on restart");
    expect(first!.getAttribute("title")).toBeNull();
    key(element.querySelector("section.ask")!, "2");
    await vi.waitFor(() => expect(element.querySelector('[data-option="1"]')?.getAttribute("aria-checked")).toBe("true"));
    expect(card.draft().picked).toEqual(["Memory"]);
  });

  it("moves the focus to the next question's option when the tab changes from inside it", async () => {
    const card = asking();
    const element = mount(QuestionCard, { asking: card, release: () => {}, focusComposer: () => {} });
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("data-option")).toBe("0"));
    key(document.activeElement!, "ArrowRight");
    await vi.waitFor(() => expect(element.querySelector(".ask-question")?.textContent).toBe("How?"));
    await vi.waitFor(() => expect(document.activeElement?.closest(".ask-option")?.textContent).toContain("Token"));
  });

  it("gives the composer back on Escape", async () => {
    const released: string[] = [];
    const element = mount(QuestionCard, { asking: asking(), release: () => released.push("release"), focusComposer: () => released.push("focus") });
    await vi.waitFor(() => expect(element.querySelector("section.ask")).not.toBeNull());
    expect(key(element.querySelector("section.ask")!, "Escape")).toBe(false);
    expect(released).toEqual(["release", "focus"]);
  });
});
