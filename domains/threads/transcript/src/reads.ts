import { Schema } from "effect";
import { action } from "@lemma/web";

/** Withdraws a steer the running turn has not taken yet, by its request's id: the transcript performs it. */
export const WithdrawSteer = action("chat/WithdrawSteer", { args: { requestId: Schema.String } });
