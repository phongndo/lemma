import { Schema } from "effect";
import { action, read } from "@lemma/web";
import type { StepDraft } from "@lemma/threads";

/**
 * A streaming step's draft, by the step's id, or `undefined` once it has landed: the transcript serves it from the
 * thread's live state, and a step's view reads it, so a delta draws only the step it belongs to.
 */
export const StepDraftRead = read("chat/StepDraft", {
  args: { stepId: Schema.String },
  // What the live state holds, as it is: nothing encodes it.
  success: Schema.declare((_: unknown): _ is StepDraft | undefined => true),
});

/** Withdraws a steer the running turn has not taken yet, by its request's id. */
export const WithdrawSteer = action("chat/WithdrawSteer", { args: { requestId: Schema.String } });
