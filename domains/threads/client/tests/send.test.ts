import { describe, expect, it } from "vitest";
import { planSend } from "../src/send.ts";
import { info } from "./fakes.ts";

describe("where a prompt goes", () => {
  const where = { cwd: undefined, background: false, pendingCwd: "/pending", unsent: false, madeHere: false };

  it("to the thread it was written in, as it is", () => {
    expect(planSend(info("t"), where)).toEqual({ _tag: "Thread", id: "t" });
    expect(planSend(info("t"), { ...where, cwd: "/work", unsent: true })).toEqual({ _tag: "Thread", id: "t" });
    expect(planSend(info("t"), { ...where, cwd: "/wt" })).toEqual({ _tag: "Thread", id: "t" });
  });

  it("a blank thread's first prompt for elsewhere: the thread moves there when made here, else a new one there takes it", () => {
    expect(planSend(info("t"), { ...where, cwd: "/wt", unsent: true, madeHere: true })).toEqual({ _tag: "Relocate", id: "t", cwd: "/wt" });
    expect(planSend(info("t"), { ...where, cwd: "/wt", unsent: true })).toEqual({ _tag: "Create", cwd: "/wt" });
  });

  it("with no thread, to a new one where asked, else where new threads start", () => {
    expect(planSend(undefined, where)).toEqual({ _tag: "Create", cwd: "/pending" });
    expect(planSend(undefined, { ...where, cwd: "/wt" })).toEqual({ _tag: "Create", cwd: "/wt" });
  });

  it("in the background, to a new thread where asked, else the thread's own directory", () => {
    expect(planSend(info("t"), { ...where, background: true })).toEqual({ _tag: "Background", cwd: "/work" });
    expect(planSend(info("t"), { ...where, background: true, cwd: "/wt" })).toEqual({ _tag: "Background", cwd: "/wt" });
    expect(planSend(undefined, { ...where, background: true })).toEqual({ _tag: "Background", cwd: "/pending" });
  });
});
