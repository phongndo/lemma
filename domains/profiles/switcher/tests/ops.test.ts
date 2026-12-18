import { describe, expect, it } from "vitest";
import type { ProfileInfo } from "@lemma/profiles";
import {
  beginOp,
  closed,
  DELETE_DIALOG,
  endOp,
  listingAnswered,
  listingAsked,
  listingFailed,
  NEW_DIALOG,
  opOf,
  reconcileDialog,
  unlisted,
} from "../src/ops.ts";
import type { ProfileOps } from "../src/ops.ts";

const profile = (name: string): ProfileInfo => ({ name, default: false, current: false, running: false, avatar: { kind: "pattern", seed: name } });

describe("a profile's op", () => {
  it("starts only while the profile is idle, each profile apart", () => {
    const none: ProfileOps = new Map();
    expect(opOf(none, "alpha")).toEqual({ _tag: "Idle" });
    const opening = beginOp(none, "alpha", { _tag: "Opening", seq: 1 });
    expect(opOf(opening, "alpha")).toEqual({ _tag: "Opening", seq: 1 });
    // Refused: the same map back.
    expect(beginOp(opening, "alpha", { _tag: "Opening", seq: 2 })).toBe(opening);
    expect(beginOp(opening, "alpha", { _tag: "Stopping", seq: 2 })).toBe(opening);
    const both = beginOp(opening, "beta", { _tag: "Stopping", seq: 3 });
    expect(opOf(both, "beta")).toEqual({ _tag: "Stopping", seq: 3 });
    expect(opOf(both, "alpha")).toEqual({ _tag: "Opening", seq: 1 });
  });

  it("ends only by the seq it started with, and leaves no entry behind", () => {
    const both = beginOp(beginOp(new Map(), "alpha", { _tag: "Opening", seq: 1 }), "beta", { _tag: "Opening", seq: 2 });
    expect(endOp(both, "beta", 1)).toBe(both);
    expect(endOp(both, "gamma", 1)).toBe(both);
    const ended = endOp(both, "alpha", 1);
    expect(opOf(ended, "alpha")).toEqual({ _tag: "Idle" });
    expect(opOf(ended, "beta")).toEqual({ _tag: "Opening", seq: 2 });
    expect(endOp(endOp(ended, "beta", 2), "beta", 2).size).toBe(0);
  });
});

describe("the profiles listed", () => {
  it("shows only the answer to the listing asked for last, keeping what it showed meanwhile", () => {
    const shown = listingAnswered(listingAsked(unlisted, 1), 1, [profile("alpha")]);
    expect(shown).toEqual({ _tag: "Listed", profiles: [profile("alpha")] });
    const twice = listingAsked(listingAsked(shown, 2), 3);
    expect(twice.profiles).toEqual([profile("alpha")]);
    const latest = listingAnswered(twice, 3, [profile("alpha"), profile("beta")]);
    expect(latest.profiles.map((each) => each.name)).toEqual(["alpha", "beta"]);
    // The earlier listing answers late: dropped.
    expect(listingAnswered(latest, 2, [])).toBe(latest);
    expect(listingAnswered(twice, 2, [])).toBe(twice);
  });

  it("keeps the profiles shown when the listing asked for last fails, and drops an earlier one's failure", () => {
    const shown = listingAnswered(listingAsked(unlisted, 1), 1, [profile("alpha")]);
    const asked = listingAsked(listingAsked(shown, 2), 3);
    expect(listingFailed(asked, 2)).toBe(asked);
    expect(listingFailed(asked, 3)).toEqual({ _tag: "Listed", profiles: [profile("alpha")] });
    expect(listingFailed(shown, 1)).toBe(shown);
  });
});

describe("the dialog of the profiles'", () => {
  const listed = [profile("alpha")];
  it("stays open while the page shows it and its profile is listed", () => {
    const deleting = { _tag: "Delete", name: "alpha" } as const;
    expect(reconcileDialog(deleting, DELETE_DIALOG, listed)).toBe(deleting);
    expect(reconcileDialog({ _tag: "New" }, NEW_DIALOG, [])).toEqual({ _tag: "New" });
    expect(reconcileDialog(closed, undefined, listed)).toBe(closed);
  });

  it("closes when its profile goes, or the page shows another dialog or none", () => {
    expect(reconcileDialog({ _tag: "Delete", name: "beta" }, DELETE_DIALOG, listed)).toEqual(closed);
    expect(reconcileDialog({ _tag: "Delete", name: "alpha" }, "providers.connect", listed)).toEqual(closed);
    expect(reconcileDialog({ _tag: "Delete", name: "alpha" }, undefined, listed)).toEqual(closed);
    expect(reconcileDialog({ _tag: "New" }, DELETE_DIALOG, listed)).toEqual(closed);
  });
});
