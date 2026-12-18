import { latest, local, onUnmount, owned, peek, Portal, ref, view } from "@lemma/web";
import { listKey, quickKey, wrapStep } from "@lemma/web/keys";
import { createQuickHold } from "@lemma/web/quick-pick";
import { holdModal } from "@lemma/frame";
import type { SearchListProps } from "@lemma/look";
import { holdFocus } from "./focus-return.ts";

/** How many options PgUp and PgDn move. */
const PAGE = 8;
let lists = 0;

type Option = Extract<SearchListProps["rows"][number], { readonly type: "option" }>;

/**
 * An option's row, a component of its own: its content is drawn with the row's `h`, so the parts in it are numbered
 * apart from the caller's content beside the list (an icon in `lead` and one in a row). Its props change only for it:
 * whether it is the active one, not which is, and handlers the list makes once, so a key that moves draws two rows.
 */
const Row = view<{
  readonly row: Option;
  readonly id: string;
  readonly active: boolean;
  readonly held: boolean;
  readonly onActive: (index: number) => void;
  readonly onPick: (index: number, quick: boolean) => void;
}>("SearchListRow", (h, { row, id, active, held, onActive, onPick }) =>
  h.div
    .class(`palette-row ${row.class ?? ""}`)
    .attrs({
      id: `${id}-${row.index}`,
      role: "option",
      "data-index": String(row.index),
      "data-active": String(active),
      "data-quick-key": held ? quickKey(row.index) : undefined,
      "aria-selected": String(active),
    })
    .on("pointermove", () => (onActive(row.index), undefined))
    .on("click", () => (onPick(row.index, false), undefined))
    .children(row.content(h)),
);

/** What an instance keeps between draws: its elements, what its rows were scrolled for, and the frame that scrolls them. */
interface Kept {
  list?: HTMLElement | undefined;
  scrolled?: { readonly active: number; readonly rows: SearchListProps["rows"] };
  frame?: number | undefined;
}

/**
 * A searchable list over the page, in the foundation's `.palette-*` classes: the backdrop, the panel, the field (a
 * combobox naming the active option), the rows, and the footer. The field keeps the focus; the rows take the keys
 * through it and the pointer on their own. It draws at the end of the page's body (`Portal`); its keys are native
 * listeners on the panel, which read the latest props. While it shows, the page's keys are held back (`holdModal`).
 */
export const SearchList = view<SearchListProps>("SearchList", (h, props, model) => {
  // Unique per instance: the page could show two lists.
  const listId = local(model, "id", () => `search-list-${++lists}`);
  const id = peek(listId);
  const hold = peek(local(model, "hold", () => createQuickHold()));
  const kept = peek(local<Kept>(model, "kept", () => ({})));
  const now = latest(model, "props", props);
  // The caller's handlers, made once: a caller may hand new ones on each draw, which would draw every row again.
  const onActive = owned(model, "onActive", () => (index: number) => now().onActive(index));
  const onPick = owned(model, "onPick", () => (index: number, quick: boolean) => now().onPick(index, quick));
  const count = props.rows.filter((row) => row.type === "option").length;
  const held = hold.held();

  // The active option stays in view as it moves, and as the rows change under it (a page of them opened in place).
  if (kept.scrolled?.active !== props.active || kept.scrolled.rows !== props.rows) {
    kept.scrolled = { active: props.active, rows: props.rows };
    const index = props.active;
    // In the next frame: the portal draws the rows after this draw. One frame at a time, and none once the list is gone.
    if (kept.frame !== undefined) cancelAnimationFrame(kept.frame);
    kept.frame = requestAnimationFrame(() => {
      kept.frame = undefined;
      kept.list?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
    });
  }
  onUnmount(model, "frame", () => {
    if (kept.frame !== undefined) cancelAnimationFrame(kept.frame);
    kept.frame = undefined;
  });

  const onKeyDown = (event: KeyboardEvent) => {
    hold.track(event);
    if (event.isComposing) return;
    const current = now();
    current.onKeyDown?.(event);
    if (event.defaultPrevented) return;
    const options = current.rows.filter((row) => row.type === "option").length;
    const keys = listKey(event);
    if (keys !== undefined) {
      event.preventDefault();
      if ("pick" in keys) current.onPick(keys.pick, true);
      else if (options > 0) current.onActive(wrapStep(current.active, keys.move, options));
    } else if (event.key === "PageDown" || event.key === "PageUp") {
      event.preventDefault();
      if (options > 0) current.onActive(event.key === "PageDown" ? Math.min(options - 1, current.active + PAGE) : Math.max(0, current.active - PAGE));
    } else if (event.key === "Enter") {
      event.preventDefault();
      current.onSubmit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      current.onEscape();
    } else if (event.key === "Tab") {
      // The focus stays in the field.
      event.preventDefault();
    }
  };

  return Portal(h, (h) =>
    h.div
      .class("backdrop palette-backdrop", props.behind === true && "behind")
      .onMount(
        ref<HTMLDivElement>((backdrop) => {
          const mousedown = (event: MouseEvent) => {
            if (event.target === event.currentTarget) now().onClose();
          };
          backdrop.addEventListener("mousedown", mousedown);
          return () => backdrop.removeEventListener("mousedown", mousedown);
        }),
      )
      .children(
        h.div
          .class(`palette ${props.class ?? ""}`)
          .attrs({ role: "dialog", "aria-modal": "true", "aria-label": props.label, "aria-labelledby": props.labelledBy })
          .onMount(
            ref<HTMLDivElement>((panel) => {
              const release = holdModal();
              panel.addEventListener("keydown", onKeyDown);
              panel.addEventListener("keyup", hold.track);
              panel.addEventListener("focusout", hold.track);
              return () => {
                release();
                panel.removeEventListener("keydown", onKeyDown);
                panel.removeEventListener("keyup", hold.track);
                panel.removeEventListener("focusout", hold.track);
              };
            }),
          )
          .children(
            props.heading,
            h.div.class("palette-input").children(
              props.lead,
              h.input
                .attrs({
                  type: props.secret === true ? "password" : "text",
                  role: "combobox",
                  "aria-expanded": "true",
                  "aria-controls": id,
                  "aria-activedescendant": props.active >= 0 && props.active < count ? `${id}-${props.active}` : undefined,
                  "aria-label": props.fieldLabel,
                  autocomplete: "off",
                  autocapitalize: "off",
                  spellcheck: "false",
                  placeholder: props.placeholder,
                  // Read-only, not disabled: a disabled field drops the focus, and with it Escape and typing once it is not.
                  readonly: props.readOnly === true ? "" : undefined,
                })
                .prop("value", props.value)
                .on("input", ({ value }) => (props.onInput(value), undefined))
                .onMount(
                  ref<HTMLInputElement>((field) => {
                    now().field?.(field);
                    // What had focus as it attached, which takes it back when it closes.
                    const giveBack = holdFocus(field.closest('[role="dialog"]') ?? field);
                    field.focus();
                    return giveBack;
                  }),
                ),
              props.trail,
            ),
            props.detail,
            props.rows.length > 0
              ? h.div
                  .attrs({ id, class: "palette-list", role: "listbox", "aria-label": "Results" })
                  .onMount(
                    ref<HTMLDivElement>((list) => {
                      kept.list = list;
                      now().list?.(list);
                      // The field keeps the focus, so the keys still reach the list.
                      const mousedown = (event: MouseEvent) => {
                        if ((event.target as Element | null)?.closest?.('[role="option"]')) event.preventDefault();
                      };
                      list.addEventListener("mousedown", mousedown);
                      return () => {
                        list.removeEventListener("mousedown", mousedown);
                        if (kept.list === list) kept.list = undefined;
                      };
                    }),
                  )
                  .children(
                    props.rows.map((row, place) =>
                      row.type === "heading"
                        ? h.div.key(`heading-${place}`).class("palette-section").attr("role", "presentation").children(row.label)
                        : row.type === "note"
                          ? h.div.key(`note-${place}`).class("palette-note").attr("role", "presentation").children(row.label)
                          : Row(h, {
                              key: `option-${row.index}`,
                              props: { row, id, active: row.index === props.active, held, onActive, onPick },
                            }),
                    ),
                  )
              : null,
            props.empty ? h.div.class("palette-empty").children(props.empty) : null,
            props.footer ? h.footer.class("palette-foot").children(props.footer) : null,
          ),
      ),
  );
});
