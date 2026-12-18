import { asksAnswer } from "@lemma/llm";
import type { ProviderInfo, SignIn, SignInStep } from "@lemma/llm";
import { copyText } from "@lemma/web/clipboard";
import { browserPlace, SignInPaste } from "@lemma/credentials/web";
import { providerBrand, timeLeft, ProviderLogo } from "@lemma/llm/web";
import { effect, get, local, ref, set, ownSignal, view } from "@lemma/web";
import { createNow } from "@lemma/web/now";
import type { View } from "@effect/ui";
import type { Accessor, LiveH, State, WebPluginContext } from "@lemma/web";
import { answerSettled, editing, pruneDeadlines, submitted, typed } from "./state.ts";
import type { Answer, Deadlines } from "./state.ts";
import { CopyButton, Dialog, ExternalIcon, Spinner } from "@lemma/look";

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Focus on arrival: a step can appear after the dialog opened, so the dialog's own autofocus has passed. */
const focus = ref<HTMLElement>((element) => queueMicrotask(() => element.focus()));

type Step<T extends SignInStep["type"]> = Extract<SignInStep, { type: T }>;

/** The address to open, whole and selectable, with a copy button: a browser on any machine can open it. */
const LinkBox = (h: LiveH, props: { readonly url: string; readonly label: string }) =>
  h.div.class("connect-url").children(
    h.code
      .attrs({ tabindex: "0", title: props.url })
      .onMount(
        ref<HTMLElement>((code) => {
          // One click selects it all, for a copy from the keyboard or another tool.
          const select = () => {
            const range = document.createRange();
            range.selectNodeContents(code);
            const selection = getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
          };
          code.addEventListener("focus", select);
          return () => code.removeEventListener("focus", select);
        }),
      )
      .children(props.url),
    CopyButton(h, { text: props.url, label: props.label }),
  );

const Waiting = (h: LiveH, text: string) => h.p.class("connect-status").attr("role", "status").children(Spinner(h), h.span(text));

/** Answers a step: resolves once the host took the answer, and rejects when it did not reach it. */
type Send = (value: string) => Promise<void>;

/** What a field needs to answer its step: how to send, and how to say a send failed. */
interface Answering {
  readonly answer: Send;
  readonly report: (error: unknown) => void;
}

/**
 * Sends `value` as the field's answer (`state`, a `local` of its), once: another Enter or click while it is sent, or
 * once the host took it, sends nothing. One that did not reach the host is reported, and can be sent again.
 */
const sendOnce = (state: State<Answer>, value: string, props: Answering) => {
  const before = get(state);
  const after = submitted(typed(before, value));
  if (after._tag !== "Sending" || before._tag !== "Editing") return;
  set(state, after);
  props.answer(value).then(
    () => set(state, (now) => answerSettled(now, true)),
    (error: unknown) => {
      set(state, (now) => answerSettled(now, false));
      props.report(error);
    },
  );
};

/** An API key to paste: stored on the host, with a link to where the provider issues one, and why the last was refused. */
const KeyField = view<
  Answering & {
    readonly provider: ProviderInfo;
    readonly step: Step<"key">;
  }
>("ConnectKeyField", (h, props, model) => {
  const answer = local<Answer>(model, "answer", editing());
  const now = get(answer);
  const keyUrl = providerBrand(props.provider.id).keyUrl;
  const typedKey = now.value.trim();
  return h.form
    .class("connect-question")
    .on("submit", () => {
      const key = get(answer).value.trim();
      if (key !== "") sendOnce(answer, key, props);
      return undefined;
    })
    .children(
      h.label.class("connect-lead").attr("for", "connect-key").children(`Paste your ${props.step.label}.`),
      props.step.problem === undefined ? null : h.p.class("connect-problem").attr("role", "alert").children(props.step.problem),
      h.div.class("connect-form").children(
        h.input
          .class("field")
          .attrs({
            id: "connect-key",
            type: "password",
            autocomplete: "off",
            spellcheck: "false",
            "aria-invalid": String(props.step.problem !== undefined),
            placeholder: "API key",
          })
          .prop("value", now.value)
          .prop("readOnly", now._tag !== "Editing")
          .on("input", ({ value: next }) => (set(answer, (was) => typed(was, next)), undefined))
          .onMount(focus),
        h.button
          .class("button button-primary")
          .attr("type", "submit")
          .prop("disabled", typedKey === "" || now._tag !== "Editing")
          .children("Save"),
      ),
      h.p.class("connect-note").children(
        `Lemma checks it with ${props.provider.name}, then stores it on the host; it is never shown again.`,
        keyUrl === undefined
          ? null
          : [
              " ",
              h.a
                .class("link-button connect-get-key")
                .attrs({
                  href: keyUrl,
                  target: "_blank",
                  rel: "noopener noreferrer",
                })
                .children("Get a key ", ExternalIcon(h)),
            ],
      ),
    );
});

/** A question the flow asks on its way (which account, which domain), in the dialog rather than over it. */
const TextField = view<Answering & { readonly step: Step<"text"> }>("ConnectTextField", (h, props, model) => {
  const answer = local<Answer>(model, "answer", editing());
  const now = get(answer);
  return (
    h.form
      .class("connect-question")
      // A blank answer is one: "blank for github.com".
      .on("submit", () => (sendOnce(answer, get(answer).value, props), undefined))
      .children(
        h.label.class("connect-lead").attr("for", "connect-text").children(props.step.title),
        h.div.class("connect-form").children(
          h.input
            .class("field")
            .attrs({
              id: "connect-text",
              type: props.step.secret ? "password" : "text",
              autocomplete: "off",
              spellcheck: "false",
              placeholder: props.step.placeholder ?? "",
            })
            .prop("value", now.value)
            .prop("readOnly", now._tag !== "Editing")
            .on("input", ({ value: next }) => (set(answer, (was) => typed(was, next)), undefined))
            .onMount(focus),
          h.button
            .class("button button-primary")
            .attr("type", "submit")
            .prop("disabled", now._tag !== "Editing")
            .children("Continue"),
        ),
      )
  );
});

/** Drawn with the step's `key`: a new step's choices mount fresh, and the first takes focus. */
const Choice = view<Answering & { readonly step: Step<"choice"> }>("ConnectChoice", (h, props, model) => {
  const answer = local<Answer>(model, "answer", editing());
  return h.div
    .class("connect-question")
    .attrs({ role: "group", "aria-label": props.step.title })
    .children(
      h.p.class("connect-lead").children(props.step.title),
      h.div.class("connect-choices").children(
        props.step.options.map((option, index) => {
          const button = h.button
            .key(option.value)
            .class("connect-choice")
            .attr("type", "button")
            .on("click", () => (sendOnce(answer, option.value, props), undefined))
            .children(
              h.span.class("connect-choice-label").children(option.label),
              option.description === undefined || option.description === "" ? null : h.span.class("connect-choice-desc").children(option.description),
            );
          return index === 0 ? button.onMount(focus) : button;
        }),
      ),
    );
});

/**
 * The one-time code to enter on the provider's site, how long it lasts, and the page to enter it on. Made in the
 * plugin's setup: its clock is the plugin's, ticking while a code shows, and its deadlines go with the sign-ins
 * (`signIns`) that showed them.
 */
const makeDeviceCode = (plugin: WebPluginContext<any>, signIns: Accessor<readonly SignIn[]>) => {
  const copyCode = plugin.action("copy code", (code: string) => copyText(code));
  /** How many codes show now: the clock ticks while one does. */
  const [showing, setShowing] = ownSignal(0);
  const now = createNow(1000, () => showing() > 0);
  /**
   * Each code's deadline, counted from when this page first showed it, on its own clock: the host's may differ. A page
   * that opened late shows more time than is left, never less; the host ends the sign-in when the code expires.
   */
  let deadlines: Deadlines = new Map();
  const deadlineOf = (step: Step<"code">) => {
    if (!deadlines.has(step.code))
      deadlines = new Map([...deadlines, [step.code, step.expiresIn === undefined ? undefined : Date.now() + step.expiresIn * 1000]]);
    return deadlines.get(step.code);
  };
  // A code no running sign-in shows any more is not shown again: its deadline goes.
  effect(() => {
    const listed = signIns();
    deadlines = pruneDeadlines(deadlines, listed);
  });
  return (h: LiveH, key: string, step: Step<"code">) => {
    const deadline = deadlineOf(step);
    const left = deadline === undefined ? undefined : timeLeft(deadline, now());
    const host = hostOf(step.url);
    return [
      h.p
        .key(`lead ${key}`)
        .class("connect-lead")
        .onMount(
          ref(() => {
            setShowing((count) => count + 1);
            return () => setShowing((count) => count - 1);
          }),
        )
        .children("Enter this code at ", h.strong(host), " to approve Lemma."),
      h.div
        .class("connect-code")
        .children(h.code.attr("aria-label", "One-time code").children(step.code), CopyButton(h, { text: step.code, label: "Copy code" })),
      h.a
        .key(`open ${key}`)
        .class("button button-primary connect-open")
        .attrs({ href: step.url, target: "_blank", rel: "noopener noreferrer" })
        .onMount(focus)
        // Copied on the way, so the code is ready to paste on the page that opens.
        .on("click", () => (copyCode(step.code), undefined))
        .children(`Copy code and open ${host} `, ExternalIcon(h)),
      LinkBox(h, { url: step.url, label: "Copy link" }),
      deadline === undefined
        ? Waiting(h, "Waiting for you to approve")
        : left === undefined
          ? h.p.class("connect-problem").children("The code expired. Cancel and connect again for a new one.")
          : Waiting(h, `Waiting for you to approve · the code expires in ${left}`),
      h.p.class("connect-note").children("Only enter this code if you started this sign-in in Lemma."),
    ];
  };
};

interface StepProps extends Answering {
  readonly provider: ProviderInfo;
  readonly signIn: Accessor<SignIn | undefined>;
}

/**
 * The body for the sign-in's step now, drawn anew for each step: `key` (the step's, in the dialog) keys what it draws,
 * so a new step mounts fresh, focus and fields with it.
 */
const makeStepBody = (plugin: WebPluginContext<any>, signIns: Accessor<readonly SignIn[]>) => {
  const DeviceCode = makeDeviceCode(plugin, signIns);
  return (h: LiveH, key: string, props: StepProps): View.Children<any, never> => {
    const current = props.signIn()?.step;
    switch (current?.type) {
      case "working":
        return [Waiting(h, current.message)];
      case "key":
        return [
          KeyField(h, {
            key,
            props: {
              provider: props.provider,
              step: current,
              answer: props.answer,
              report: props.report,
            },
          }),
        ];
      case "text":
        return [TextField(h, { key, props: { step: current, answer: props.answer, report: props.report } })];
      case "choice":
        return [Choice(h, { key, props: { step: current, answer: props.answer, report: props.report } })];
      case "code":
        return DeviceCode(h, key, current);
      case "browser":
        return [
          h.p.class("connect-lead").children("Open this page in a browser and approve access. Lemma finishes signing in on its own."),
          LinkBox(h, { url: current.url, label: "Copy link" }),
          h.div
            .key(key)
            .class("connect-actions")
            .children(
              h.a
                .class("button button-primary connect-open")
                .attrs({
                  href: current.url,
                  target: "_blank",
                  rel: "noopener noreferrer",
                })
                .onMount(focus)
                .children("Open in browser ", ExternalIcon(h)),
              h.span.class("connect-hint").children("or copy the link into any browser"),
            ),
          Waiting(h, "Waiting for you to approve in the browser"),
          current.paste === undefined
            ? null
            : SignInPaste(h, {
                key: `paste ${key}`,
                props: {
                  class: "connect-paste",
                  placeholder: current.paste.placeholder,
                  // Its failure (a wrong address, a sign-in gone by) is the paste field's to show.
                  submit: props.answer,
                },
              }),
        ];
      default:
        return [Waiting(h, "Connecting")];
    }
  };
};

export interface ConnectDialogProps {
  readonly provider: ProviderInfo;
  /** How it connects, when the title does not say: `Sign in with ChatGPT`, `API key`. */
  readonly method?: string | undefined;
  readonly signIn: Accessor<SignIn | undefined>;
  /** Answers the sign-in's open step. Rejects when the answer did not reach it. */
  readonly answer: (signIn: SignIn, value: string) => Promise<void>;
  /** Says that an answer typed or picked did not reach the sign-in. The pasted address's field says so itself. */
  readonly report: (error: unknown) => void;
  /** Cancels the sign-in wherever it runs. */
  readonly onCancel: () => void;
  /** Another client started it: the dialog offers to close and leave it running, besides cancelling it. */
  readonly elsewhere: boolean;
  /** What Escape and the close button do: cancel this page's own login, or close and leave another client's running. */
  readonly onClose: () => void;
}

/**
 * Connecting a provider in one place, whichever way: what its sign-in on the host asks now (`SignIn.step`), whichever
 * client started it. The API key to paste, or the page to open (here, or copied into a browser anywhere) and the code to
 * enter there, what it waits for, and the flow's other questions. Answers go to the host, which moves the sign-in on.
 * Closing it cancels this page's own login, and leaves another client's running. Made with the plugin's handle, for its
 * actions and its clock, and with the sign-ins the host lists, which its device codes' deadlines go with.
 */
export const makeConnectDialog = (plugin: WebPluginContext<any>, signIns: Accessor<readonly SignIn[]>) => {
  const StepBody = makeStepBody(plugin, signIns);
  return view<ConnectDialogProps>("ConnectDialog", (h, props) => {
    const answer = (value: string): Promise<void> => {
      const signIn = props.signIn();
      return signIn === undefined ? Promise.reject(new Error("The sign-in has ended")) : props.answer(signIn, value);
    };
    const signIn = props.signIn();
    /**
     * What the body is keyed by: a step that asks by its number, so one asked again (a refused key) starts with a clean
     * field; another by what it shows, so the same page or code shown again (once a paste is withdrawn) stays as it was.
     */
    const stepKey = (() => {
      if (signIn === undefined) return undefined;
      const { step } = signIn;
      if (asksAnswer(step)) return `ask ${signIn.seq}`;
      return step.type === "browser" ? `browser ${step.url}` : step.type === "code" ? `code ${step.code}` : step.type;
    })();
    /** A page from another machine than the host: what is stored, is stored on the host. */
    const remote = browserPlace(location.hostname) === "elsewhere";
    const info = signIn?.info;
    return Dialog(h, {
      class: "connect",
      label: `Connect ${props.provider.name}`,
      title: h.span.class("connect-title").children(
        ProviderLogo(h, {
          id: props.provider.id,
          name: props.provider.name,
          custom: props.provider.logo,
        }),
        h.span(
          `Connect ${props.provider.name}`,
          props.method === undefined || props.method === "" ? null : h.span.class("connect-method").children(props.method),
        ),
      ),
      onClose: props.onClose,
      // A stray click beside it, on the way back from the browser, should not cancel a login about to finish.
      closeOnBackdrop: false,
      footer: [
        remote ? h.span.class("connect-host").children(`Stored on the host at ${location.hostname}`) : null,
        h.button
          .class("button")
          .attr("type", "button")
          .on("click", () => (props.onCancel(), undefined))
          .children(props.elsewhere ? "Cancel sign-in" : "Cancel"),
        props.elsewhere
          ? h.button
              .class("button")
              .attr("type", "button")
              .on("click", () => (props.onClose(), undefined))
              .children("Close")
          : null,
      ],
      children: [
        info === undefined
          ? null
          : h.p.class("connect-info").children(
              info.message,
              info.links?.flatMap((link) => [
                " ",
                h.a
                  .class("link-button connect-get-key")
                  .attrs({
                    href: link.url,
                    target: "_blank",
                    rel: "noopener noreferrer",
                  })
                  .children(`${link.label ?? hostOf(link.url)} `, ExternalIcon(h)),
              ]) ?? null,
            ),
        // Before the host lists the sign-in, and once it has ended while the page catches up, it is connecting.
        ...(stepKey === undefined
          ? [Waiting(h, "Connecting")]
          : StepBody(h, stepKey, {
              provider: props.provider,
              signIn: props.signIn,
              answer,
              report: props.report,
            })),
      ],
    });
  });
};
