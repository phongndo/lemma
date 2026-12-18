import { get, local, set, view } from "@lemma/web";
import { errorMessage } from "@lemma/contracts";

/*
 * Signing in as the web app shows it, whichever plugin's sign-in it is (a model provider's, an MCP server's).
 */

/**
 * Where the person's browser is: on the host's machine when this page came from it (`localhost`), elsewhere otherwise.
 * A page reached through an SSH port forward says `here` too, so `here` makes no choice for the person; only
 * `elsewhere` does.
 */
export const browserPlace = (hostname: string): "here" | "elsewhere" => (/^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname) ? "here" : "elsewhere");

export interface SignInPasteProps {
  readonly class?: string;
  readonly placeholder?: string | undefined;
  /** Finishes the sign-in with the address. Returns the call, so its failure shows under the field. */
  readonly submit: (address: string) => PromiseLike<unknown>;
}

/** Where a pasted address is: none sent, or one on its way, or one refused (`error`: why). */
export type PasteSend = { readonly _tag: "Idle" } | { readonly _tag: "Sending" } | { readonly _tag: "Failed"; readonly error: string };

/** Sends while none is on its way; a new send clears what the last one failed with. Undefined when it sends nothing. */
export const pasteSent = (send: PasteSend): PasteSend | undefined => (send._tag === "Sending" ? undefined : { _tag: "Sending" });

/** What the send on its way came to: Idle once the sign-in took it, else why it failed. */
export const pasteSettled = (send: PasteSend, error: string | undefined): PasteSend =>
  send._tag !== "Sending" ? send : error === undefined ? { _tag: "Idle" } : { _tag: "Failed", error };

/**
 * For a browser that cannot reach the host (on another device), whose sign-in ends on a page that does not load: the
 * address of that page finishes the sign-in, pasted here (`submit`). Open from the start when this page itself came
 * from another machine than the host; the person opens and closes it after. A `submit` that fails says why under the
 * field, which keeps the address. Draw it with `SignInPaste(h, { props })`.
 */
export const SignInPaste = view<SignInPasteProps>("SignInPaste", (h, props, model) => {
  const value = local(model, "value", "");
  const sending = local<PasteSend>(model, "send", { _tag: "Idle" });
  // Nothing it runs rejects: a failing `submit` is shown, not thrown.
  const send = async () => {
    const address = get(value).trim();
    const next = pasteSent(get(sending));
    if (address === "" || next === undefined) return;
    set(sending, next);
    let failed: string | undefined;
    try {
      await props.submit(address);
    } catch (cause) {
      failed = errorMessage(cause);
    }
    set(sending, (now) => pasteSettled(now, failed));
  };
  const now = get(sending);
  const message = now._tag === "Failed" ? now.error : undefined;
  return (
    h.details
      .attr("class", props.class)
      // An attribute, not the controlled `open`: it sets where the details start, and the person's toggles stay.
      .attr("open", browserPlace(location.hostname) === "elsewhere" ? "" : undefined)
      .children(
        h.summary("Browser on another device?"),
        h.p(
          "After you approve, the browser may land on a page that doesn't load. That's expected: copy the page's address from the address bar and paste it here.",
        ),
        h.form
          .on("submit", () => (void send(), undefined))
          .children(
            h.input
              .class("field")
              .attrs({
                type: "text",
                autocomplete: "off",
                spellcheck: "false",
                "aria-label": "The address the browser landed on",
                placeholder: props.placeholder ?? "Paste the address",
              })
              .prop("value", get(value))
              .on("input", ({ value: typed }) => (set(value, typed), undefined)),
            h.button
              .class("button", "small")
              .attr("type", "submit")
              .prop("disabled", now._tag === "Sending" || get(value).trim() === "")
              .children(now._tag === "Sending" ? "Signing in…" : "Continue"),
          ),
        message ? h.p.attr("role", "alert").children(message) : null,
      )
  );
});
