import { fieldText, get, local, set, textValue, view } from "@lemma/web";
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
  readonly submit: (address: string) => unknown;
}

/**
 * For a browser that cannot reach the host (on another device), whose sign-in ends on a page that does not load: the
 * address of that page finishes the sign-in, pasted here (`submit`). Open from the start when this page itself came
 * from another machine than the host; the person opens and closes it after. A `submit` that fails says why under the
 * field, which keeps the address. Draw it with `SignInPaste(h, { props })`.
 */
export const SignInPaste = view<SignInPasteProps>("SignInPaste", (h, props, model) => {
  const value = local(model, "value", "");
  const error = local<string | undefined>(model, "error", undefined);
  const sending = local(model, "sending", false);
  // Nothing it runs rejects: a failing `submit` is shown, not thrown.
  const send = async () => {
    const address = get(value).trim();
    if (address === "" || get(sending)) return;
    set(sending, true);
    set(error, undefined);
    try {
      await props.submit(address);
    } catch (cause) {
      set(error, errorMessage(cause));
    } finally {
      set(sending, false);
    }
  };
  const message = get(error);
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
              .prop(textValue, fieldText(get(value)))
              .on("input", ({ value: typed }) => (set(value, typed), undefined)),
            h.button
              .class("button", "small")
              .attr("type", "submit")
              .prop("disabled", get(sending) || get(value).trim() === "")
              .children(get(sending) ? "Signing in…" : "Continue"),
          ),
        message ? h.p.attr("role", "alert").children(message) : null,
      )
  );
});
