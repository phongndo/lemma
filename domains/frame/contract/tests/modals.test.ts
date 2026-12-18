import { describe, expect, test } from "vitest";
import { holdModal, modalShown } from "@lemma/frame";

describe("modals", () => {
  test("show while any hold is kept, and a release twice lets go once", () => {
    expect(modalShown()).toBe(false);
    const first = holdModal();
    const second = holdModal();
    first();
    first();
    expect(modalShown()).toBe(true);
    second();
    expect(modalShown()).toBe(false);
  });
});
