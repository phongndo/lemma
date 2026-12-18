import { Layers, holdWhileRead } from "@lemma/frame";
import { Notify, Slots, defineWebPlugin, effect, latest, memo, ref, view } from "@lemma/web";
import type { Toast } from "@lemma/web";
import { AlertIcon, CopyButton, ExternalIcon, XIcon } from "@lemma/look";
import { createLifetimes } from "./lifetimes.ts";
import styles from "./toasts.css?inline";

/** At most this many show at once; one more dismisses the oldest. */
const AT_MOST = 6;

interface ToastProps {
  readonly toast: Toast;
  readonly onDismiss: () => void;
  readonly hold: (held: boolean) => void;
}

const ToastView = view<ToastProps>("Toast", (h, props, model) => {
  const now = latest(model, "props", props);
  const links = props.toast.links ?? [];
  return (
    h.div
      .class(`toast toast-${props.toast.level}`)
      .attr("role", props.toast.level === "error" ? "alert" : "status")
      // Held while it is read (the pointer on it, keyboard focus in it), so it is not dismissed then.
      .onMount(ref(holdWhileRead((held) => now().hold(held))))
      .children(
        h.div.class("toast-main").children(
          props.toast.level !== "info" ? AlertIcon(h) : null,
          h.div
            .class("toast-text")
            .children(h.span(props.toast.message), props.toast.source ? h.span.class("toast-source").children(props.toast.source) : null),
          props.toast.level !== "info" ? CopyButton(h, { text: props.toast.message, label: "Copy message" }) : null,
          h.button
            .class("icon-button")
            .attrs({ "aria-label": "Dismiss", "data-tip": "Dismiss" })
            .on("click", () => (props.onDismiss(), undefined))
            .children(XIcon(h)),
        ),
        links.length > 0
          ? h.div.class("toast-links").children(
              links.map((link) =>
                h.a
                  .class("button small")
                  .attrs({ href: link.url, target: "_blank", rel: "noopener noreferrer" })
                  .children(link.label ?? new URL(link.url, location.href).host, " ", ExternalIcon(h)),
              ),
            )
          : null,
      )
  );
});

/**
 * Draws the `Notify` messages in a corner of the page, but those a view
 * claims, and decides how long they stay: each is dismissed when its time is
 * up (counted again from the start once the pointer or focus leaves it), and
 * the oldest when too many show. Turning it off leaves the messages undrawn,
 * not lost.
 */
export default defineWebPlugin({
  id: "frame.toasts",
  styles,
  requires: { notify: Notify, slots: Slots },
  setup: ({ notify, slots }, plugin) => {
    const shown = memo(() => notify.toasts().filter((item) => !notify.claimed(item)));
    const lifetimes = createLifetimes(
      (ms, run) => plugin.after(ms, run, { name: "dismiss toast" }),
      (id) => notify.dismiss(id),
    );
    effect(() => lifetimes.sync(notify.toasts(), shown()));
    effect(() => {
      for (const item of shown().slice(0, -AT_MOST)) notify.dismiss(item.id);
    });
    slots.add(Layers, {
      id: "toasts",
      order: 100,
      component: view("Toasts", (h) =>
        h.div
          .class("toasts")
          .attr("aria-live", "polite")
          .children(
            shown().map((item) =>
              ToastView(h, {
                key: String(item.id),
                props: { toast: item, onDismiss: () => notify.dismiss(item.id), hold: (holding) => lifetimes.hold(item, holding) },
              }),
            ),
          ),
      ),
    });
  },
});
