// @vitest-environment happy-dom
import { BrowserHost } from "@effect/ui/html";
import { view } from "@lemma/web";
import { Effect, Fiber, Layer } from "effect";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SignInPaste } from "../src/web.ts";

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
});
const type = (input: HTMLInputElement, text: string) => {
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("the field a sign-in's address is pasted in", () => {
  test("sends the address trimmed, in place of submitting the form, and says why one failed", async () => {
    const sent: string[] = [];
    const Page = view("Page", (h) =>
      SignInPaste(h, {
        props: {
          class: "connect-paste",
          submit: async (address) => {
            sent.push(address);
            throw new Error("That address is not a sign-in's");
          },
        },
      }),
    );
    const element = mount(Page);
    const input = await vi.waitFor(() => element.querySelector("input")!);
    const button = element.querySelector("button")!;
    expect(element.querySelector("details")?.className).toBe("connect-paste");
    expect(input.placeholder).toBe("Paste the address");
    expect(button.disabled).toBe(true);
    type(input, "  http://localhost:1455/callback?code=x  ");
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    element.querySelector("form")!.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(element.querySelector('[role="alert"]')?.textContent).toBe("That address is not a sign-in's"));
    expect(sent).toEqual(["http://localhost:1455/callback?code=x"]);
    expect(input.value).toBe("  http://localhost:1455/callback?code=x  ");
    expect(button.textContent).toBe("Continue");
  });

  test("starts closed for a browser on the host's machine, and stays as the person leaves it while they type", async () => {
    const Page = view("Page", (h) => SignInPaste(h, { props: { submit: () => undefined } }));
    const element = mount(Page);
    const details = await vi.waitFor(() => element.querySelector("details")!);
    expect(location.hostname).toBe("localhost");
    expect(details.open).toBe(false);
    details.open = true;
    const input = element.querySelector("input")!;
    type(input, "x");
    await vi.waitFor(() => expect(element.querySelector("button")!.disabled).toBe(false));
    expect(details.open).toBe(true);
  });
});
