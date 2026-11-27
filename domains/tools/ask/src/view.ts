import type { ToolBodyProps, ToolView } from "@lemma/threads";
import { view } from "@lemma/web";
import { describeAnswer } from "./draft.ts";
import type { AskDetails, AskQuestion } from "./questions.ts";

const questionsOf = (args: Record<string, unknown> | undefined): readonly AskQuestion[] =>
  Array.isArray(args?.questions) ? (args.questions as AskQuestion[]).filter((question) => typeof question?.question === "string") : [];

const detailsOf = (details: unknown): AskDetails | undefined => {
  const outcome = (details as Partial<AskDetails> | undefined)?.outcome;
  return typeof outcome?.kind === "string" && Array.isArray((details as AskDetails).questions) ? (details as AskDetails) : undefined;
};

/** A call opened: each question with what became of it. */
const AskBody = view<ToolBodyProps>("AskBody", (h, props) => {
  const details = detailsOf(props.result?.details);
  const questions = details?.questions ?? questionsOf(props.args);
  /** Why the tool refused the call (its questions could not be asked as they were), from its error result. */
  const refusal =
    props.result?.isError === true && details === undefined
      ? props.result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(" ")
      : undefined;
  const answer = (index: number) => {
    const outcome = details?.outcome;
    return outcome?.kind === "answered" ? describeAnswer(outcome.answers[index]) : undefined;
  };
  const note = (text: string) => h.p.class("muted small").children(text);
  const said =
    props.state === "running" || props.state === "queued"
      ? note("Waiting for your answer, in the composer.")
      : refusal
        ? note(`Not asked: ${refusal}`)
        : details?.outcome.kind === "replied"
          ? note("You replied with a message instead of answering.")
          : details?.outcome.kind === "unavailable"
            ? note("Nobody was there to answer, so the agent went on with its own judgement.")
            : details === undefined
              ? note("Not answered: the turn ended first.")
              : null;
  return h.div.class("ask-record").children(
    said,
    h.ol(
      questions.map((question, index) => {
        const text = answer(index);
        return h.li(h.span.class("ask-record-question").children(question.question), text ? h.span.class("ask-record-answer").children(text) : null);
      }),
    ),
  );
});

/** How the chat and the trajectory show an `ask_user` call: its first question, and when opened, every answer. */
export const askView: ToolView = {
  icon: "chat",
  summary: (args) => {
    const questions = questionsOf(args);
    const first = questions[0];
    if (first === undefined) return {};
    return { primary: first.question, ...(questions.length > 1 ? { secondary: `and ${questions.length - 1} more` } : {}) };
  },
  streaming: "question",
  action: ["asked", "question", "questions"],
  body: AskBody,
};
