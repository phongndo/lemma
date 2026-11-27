// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ConnectionStatus } from "@lemma/client";
import { get, island, set, state, view } from "@lemma/web";
import { ConnectionBadge, ConnectionNotice } from "../src/status.ts";

const islands: { readonly dispose: () => void }[] = [];
afterEach(() => {
  for (const each of islands.splice(0)) each.dispose();
  document.body.innerHTML = "";
});

const draw = (component: unknown) => {
  const element = document.createElement("div");
  document.body.append(element);
  islands.push(island(component, {}, element));
  return element;
};

describe("the connection", () => {
  test("a compact badge counts down to the next try in its tooltip, its label hidden", async () => {
    const status = state<ConnectionStatus>({ state: "reconnecting", generation: 1, attempts: 1, retryAt: 5_000 } as ConnectionStatus);
    const now = state(0);
    const element = draw(view("Badge", (h) => ConnectionBadge(h, { status: get(status), now: () => get(now), compact: true })));
    await vi.waitFor(() => expect(element.querySelector(".connection")?.getAttribute("data-tip")).toBe("Reconnecting in 5s"));
    const badge = element.querySelector(".connection")!;
    expect(badge.className).toBe("connection connection-reconnecting connection-compact");
    expect(badge.getAttribute("role")).toBe("status");
    expect(badge.querySelector(".connection-hidden")?.textContent).toBe("Reconnecting in 5s");
    set(now, 4_500);
    await vi.waitFor(() => expect(badge.getAttribute("data-tip")).toBe("Reconnecting…"));
    set(status, { state: "connected", generation: 1, attempts: 0 } as ConnectionStatus);
    await vi.waitFor(() => expect(badge.getAttribute("data-tip")).toBe("Connected"));
  });

  test("the notice shows while the host is unreachable, and goes once it is back", async () => {
    const status = state<ConnectionStatus>({ state: "connecting", generation: 0, attempts: 2, error: "ECONNREFUSED" } as ConnectionStatus);
    const element = draw(view("Notice", (h) => ConnectionNotice(h, { status: () => get(status), now: () => 0 })));
    await vi.waitFor(() => expect(element.querySelector(".connection-notice")?.getAttribute("role")).toBe("alert"));
    expect(element.querySelector(".connection-notice-help")?.textContent).toBe("Is it running? Open the link it printed — the page needs its ?token=.");
    expect(element.querySelector(".callout-detail")?.textContent).toBe("ECONNREFUSED");
    set(status, { state: "connected", generation: 1, attempts: 0 } as ConnectionStatus);
    await vi.waitFor(() => expect(element.querySelector(".connection-notice")).toBeNull());
  });
});
