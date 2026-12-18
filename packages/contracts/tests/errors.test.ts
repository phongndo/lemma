import { Cause, Data } from "effect";
import { describe, expect, test } from "vitest";
import { causeMessage, errorMessage } from "../src/host.ts";
import { errorCheck, HostError, isHostError } from "../src/status.ts";

describe("errorMessage", () => {
  test("an Error's message, an object's message string, or the value as a string", () => {
    expect(errorMessage(new Error("broke"))).toBe("broke");
    expect(errorMessage({ _tag: "Failed", message: "said so" })).toBe("said so");
    expect(errorMessage({ message: 7 })).toBe("[object Object]");
    expect(errorMessage("plain")).toBe("plain");
    expect(errorMessage(undefined)).toBe("undefined");
  });

  test("causeMessage says what the squashed cause does", () => {
    expect(causeMessage(Cause.fail(new Error("failed")))).toBe("failed");
    expect(causeMessage(Cause.die("died"))).toBe("died");
  });
});

describe("errorCheck and isHostError", () => {
  class ProbeError extends Data.TaggedError("ProbeError")<{ readonly reason: "Busy" | "NotFound"; readonly message: string }> {}
  class Plain extends Data.TaggedError("Plain")<{ readonly message: string }> {}
  const isProbeError = errorCheck<ProbeError>("ProbeError");
  const isPlain = errorCheck<Plain>("Plain");
  const received = new HostError({ code: "NotFound", tag: "ProbeError", subject: "s1", message: "gone" });
  const unserved = new HostError({ code: "NotFound", subject: "probe.get", message: 'No channel "probe.get"' });

  test("a domain's check reads its error as thrown in the host and as a client receives it, with or without a reason", () => {
    expect(isProbeError(new ProbeError({ reason: "NotFound", message: "gone" }), "NotFound")).toBe(true);
    expect(isProbeError(received, "NotFound")).toBe(true);
    expect(isProbeError(received)).toBe(true);
    expect(isProbeError(received, "Busy")).toBe(false);
    expect(isProbeError(new ProbeError({ reason: "Busy", message: "" }), "NotFound")).toBe(false);
    // An error with no reason goes by its tag, which is its code.
    expect(isPlain(new Plain({ message: "" }), "Plain")).toBe(true);
    expect(isPlain(new HostError({ code: "Plain", tag: "Plain", message: "" }))).toBe(true);
  });

  test("the runtime's own failure is never a domain's, nor a domain's the runtime's", () => {
    expect([isProbeError(unserved), isProbeError(unserved, "NotFound"), isProbeError(new Error("NotFound"))]).toEqual([false, false, false]);
    expect([isHostError(unserved, "NotFound"), isHostError(unserved, "NotFound", "probe.get")]).toEqual([true, true]);
    expect([isHostError(received, "NotFound"), isHostError(unserved, "NotFound", "probe.other"), isHostError(unserved, "Withdrawn")]).toEqual([
      false,
      false,
      false,
    ]);
  });

  test("a failed check leaves the error's type as it was, and a reason the error does not have does not compile", () => {
    const thrown = new ProbeError({ reason: "Busy", message: "" }) as ProbeError;
    if (!isProbeError(thrown, "NotFound")) expect(thrown.reason).toBe("Busy");
    const error = unserved as HostError;
    if (!isHostError(error, "Withdrawn")) expect(error.code).toBe("NotFound");
    // @ts-expect-error: not one of ProbeError's reasons
    isProbeError(thrown, "Gone");
    // @ts-expect-error: not one of the runtime's codes
    isHostError(error, "Nonsense");
  });
});
