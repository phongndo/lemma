import { Portal, latest, ref, view } from "@lemma/web";
import { holdModal } from "@lemma/frame";
import type { DialogProps } from "@lemma/look";
import { Icon } from "@lemma/look";
import { holdFocus } from "./focus-return.ts";

const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])";

/**
 * Modal shell: backdrop, Esc to close, focus moved in on open and restored on
 * close, Tab kept inside. While it shows, the page's keys are held back
 * (`holdModal`), whether or not `Dialogs` opened it. Focus goes back to what
 * had it as the dialog attached, through any dialog it replaced
 * (`holdFocus`). Without a `title`
 * there is no header: the body leads (a search field) and names the dialog
 * through `label`. It draws at the end of
 * the page's body (`Portal`); its keys and the backdrop's press are native
 * listeners, which read the latest props.
 */
export const Dialog = view<DialogProps>("Dialog", (h, props, model) => {
  const now = latest(model, "props", props);
  return Portal(h, (h) =>
    h.div
      .class("backdrop")
      .onMount(
        ref<HTMLDivElement>((backdrop) => {
          const mousedown = (event: MouseEvent) => {
            const current = now();
            if (event.target === event.currentTarget && current.closeOnBackdrop !== false) current.onClose?.();
          };
          backdrop.addEventListener("mousedown", mousedown);
          return () => backdrop.removeEventListener("mousedown", mousedown);
        }),
      )
      .children(
        h.div
          .class(`dialog ${props.class ?? ""}`)
          .attrs({ role: "dialog", "aria-modal": "true", "aria-label": props.label, tabindex: "-1" })
          .onMount(
            ref<HTMLDivElement>((panel) => {
              // What had focus as it attached, which takes it back when it closes.
              const giveBack = holdFocus(panel);
              const release = holdModal();
              const focusables = () => [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.hasAttribute("disabled"));
              const keydown = (event: KeyboardEvent) => {
                const onClose = now().onClose;
                if (event.key === "Escape" && onClose !== undefined) {
                  event.preventDefault();
                  event.stopPropagation();
                  onClose();
                } else if (event.key === "Tab") {
                  const items = focusables();
                  // Nothing to go to: focus stays where it is, in the dialog.
                  if (items.length === 0) return void event.preventDefault();
                  // From the panel itself, or from what is not among its controls, either way goes round too, not behind it.
                  const at = items.indexOf(document.activeElement as HTMLElement);
                  if (event.shiftKey && at <= 0) {
                    event.preventDefault();
                    items.at(-1)!.focus();
                  } else if (!event.shiftKey && (at === -1 || at === items.length - 1)) {
                    event.preventDefault();
                    items[0]!.focus();
                  }
                }
              };
              panel.addEventListener("keydown", keydown);
              // Prefer an explicit target, then the first control in the body or footer, before the close button.
              queueMicrotask(() => {
                const autofocus =
                  panel.querySelector<HTMLElement>("[autofocus], [data-autofocus]") ??
                  focusables().find((el) => !el.closest(".dialog-head")) ??
                  focusables()[0] ??
                  panel;
                autofocus.focus();
              });
              return () => {
                panel.removeEventListener("keydown", keydown);
                release();
                giveBack();
              };
            }),
          )
          .children(
            props.title
              ? h.header.class("dialog-head").children(
                  h.h2(props.title),
                  props.onClose
                    ? // Its own key: the caller's content, drawn with the caller's `h`, numbers its parts apart from these.
                      h.button
                        .class("icon-button")
                        .attr("aria-label", "Close")
                        .on("click", () => (now().onClose?.(), undefined))
                        .children(Icon(h, { name: "x" }, { key: "kit.dialog.close" }))
                    : null,
                )
              : null,
            h.div.class("dialog-body").children(props.children),
            props.footer ? h.footer.class("dialog-foot").children(props.footer) : null,
          ),
      ),
  );
});
