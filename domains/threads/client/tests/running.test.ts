import { describe, expect, it } from "vitest";
import { applyListed, asked, heardOf, superseded } from "../src/running.ts";

describe("a list of running turns", () => {
  it("decides every thread nothing was heard of since it was asked", () => {
    expect(applyListed(asked, ["a", "b"], ["b", "c"])).toEqual(["b", "c"]);
    const same = ["a"];
    expect(applyListed(asked, same, ["a"])).toBe(same);
  });

  it("leaves the threads whose turns started or ended since as they are", () => {
    const ask = heardOf(heardOf(asked, "ended"), "started");
    expect(applyListed(ask, ["started", "other"], ["ended", "other", "new"])).toEqual(["started", "other", "new"]);
    expect(heardOf(ask, "ended")).toBe(ask);
  });

  it("says nothing once a fresher list came", () => {
    const ask = superseded(heardOf(asked, "a"));
    const current = ["a"];
    expect(applyListed(ask, current, ["b"])).toBe(current);
    expect(heardOf(ask, "b")).toBe(ask);
  });
});
