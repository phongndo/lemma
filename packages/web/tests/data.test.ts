// @vitest-environment happy-dom
import { Component } from "@effect/ui";
import { BrowserHost } from "@effect/ui/html";
import { Story } from "@effect/ui/testing";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Effect, Fiber, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { afterEach, describe, expect, test, vi } from "vitest";
import { action, perform, provide, read, serve } from "../src/data.ts";
import { run, view } from "../src/live.ts";
import { root, signal } from "../src/reactive.ts";

const running: Fiber.Fiber<unknown, unknown>[] = [];
const mount = (component: unknown, props: unknown = {}) => {
  const element = document.createElement("div");
  document.body.append(element);
  running.push(Layer.launch(BrowserHost.mount(component as never, props as never, element) as Layer.Layer<never>).pipe(Effect.runFork));
  return element;
};
afterEach(async () => {
  await Promise.all(running.splice(0).map((fiber) => Effect.runPromise(Fiber.interrupt(fiber))));
  document.body.replaceChildren();
});

const Title = read("test/Title", { args: { id: Schema.String }, success: Schema.String });

describe("reads", () => {
  test("a view reads what its provider's accessor holds, by its args; readers of one key share one accessor", async () => {
    const [titles, setTitles] = signal<Record<string, string>>({ a: "first", b: "second" });
    const asked: string[] = [];
    const Label = view<{ readonly id: string }>(
      "Label",
      (h) => h.i.class("label").children(AsyncResult.isSuccess(h.queries.title) ? String(h.queries.title.value) : "…"),
      { queries: { title: { query: Title, args: ({ props }) => ({ id: props.id }) } } },
    );
    const List = provide(
      view("List", (h) =>
        h.div(Label(h, { key: "1", props: { id: "a" } }), Label(h, { key: "2", props: { id: "a" } }), Label(h, { key: "3", props: { id: "b" } })),
      ),
      serve(Title, ({ id }) => {
        asked.push(id);
        return () => titles()[id] ?? "";
      }),
    );
    const element = mount(List);
    const labels = () => [...element.querySelectorAll(".label")].map((label) => label.textContent);
    await vi.waitFor(() => expect(labels()).toEqual(["first", "first", "second"]));
    setTitles({ a: "renamed", b: "second" });
    await vi.waitFor(() => expect(labels()).toEqual(["renamed", "renamed", "second"]));
    expect(asked.sort()).toEqual(["a", "b"]);
  });
});

const Remove = action("test/Remove", { args: { id: Schema.String } });

describe("actions", () => {
  test("a view issues an action its provider performs; one that fails is its plugin's fault, and the view stays", async () => {
    const removed: string[] = [];
    const faults: unknown[] = [];
    const Row = view<{ readonly id: string }>("Row", (h, props) =>
      h.button
        .class(`remove-${props.id}`)
        .on("click", run(Remove.make({ id: props.id })))
        .children(props.id),
    );
    const List = root(
      () =>
        provide(
          view("Removable", (h) => h.div(Row(h, { key: "a", props: { id: "a" } }), Row(h, { key: "bad", props: { id: "bad" } }))),
          perform(Remove, ({ id }) => (id === "bad" ? Promise.reject(new Error("cannot remove")) : void removed.push(id))),
        ),
      (error) => faults.push(error),
    );
    const element = mount(List);
    await vi.waitFor(() => expect(element.querySelector(".remove-a")).not.toBeNull());
    element.querySelector<HTMLElement>(".remove-a")!.click();
    await vi.waitFor(() => expect(removed).toEqual(["a"]));
    element.querySelector<HTMLElement>(".remove-bad")!.click();
    await vi.waitFor(() => expect(faults.map(String)).toEqual(["Error: cannot remove"]));
    expect(element.querySelector(".remove-a")?.textContent).toBe("a");
  });

  test("a click on a view issues its action as data a scene checks, with no provider", () =>
    Effect.gen(function* () {
      const Row = view<{ readonly id: string }>("SceneRow", (h, props) =>
        h.button.attr("aria-label", "Remove").on("click", run(Remove.make({ id: props.id }))),
      );
      const scene = yield* HtmlScene.make(Row as never, { id: "t1" } as never);
      scene
        .click(HtmlLocator.role("button", { name: "Remove" }))
        .expectExact(Remove.make({ id: "t1" }) as never)
        .resolve(Remove as never, Component.noop as never);
    }).pipe(Effect.scoped, Effect.runPromise));

  test("what a view issues is data a story checks, with no provider", () =>
    Effect.gen(function* () {
      const Row = view<{ readonly id: string }>("StoryRow", (h, props) => h.button.on("click", run(Remove.make({ id: props.id }))));
      const story = yield* Story.make(Row as never, { id: "t1" } as never);
      story
        .send(run(Remove.make({ id: "t1" })) as never)
        .expectExact(Remove.make({ id: "t1" }) as never)
        .resolve(Remove as never, Component.noop as never);
    }).pipe(Effect.scoped, Effect.runPromise));
});
