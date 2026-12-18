import { root } from "@lemma/web";
import { describe, expect, it } from "vitest";
import { createAsks } from "../src/asks.ts";

describe("the subjects the dock's panels are asked", () => {
  it("keep each panel's last, with a seq that rises with each ask, the same subject asked again included", () => {
    const asks = root(() => createAsks());
    expect(asks.asked("devtools.trace")).toBeUndefined();
    asks.ask("devtools.trace", "turn:2");
    const first = asks.asked("devtools.trace")!;
    expect(first.subject).toBe("turn:2");
    expect(asks.subject("devtools.trace")).toBe("turn:2");
    // Another panel's ask leaves this one's as it was, the same object.
    asks.ask("devtools.plugins", "web:look.kit");
    expect(asks.asked("devtools.trace")).toBe(first);
    asks.ask("devtools.trace", "turn:2");
    const again = asks.asked("devtools.trace")!;
    expect(again.subject).toBe("turn:2");
    expect(again.seq).toBeGreaterThan(first.seq);
  });
});
