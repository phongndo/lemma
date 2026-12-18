import { latest, owned, ref, view } from "@lemma/web";
import type { Accessor, Content, LiveH } from "@lemma/web";
import { clearsOnEscape, rowKeys } from "./keys.ts";

/*
 * The pieces every panel's toolbar and table are made of, in the foundation's `dt-` vocabulary. Keys and a row's
 * click need the DOM event (to cancel it, or to see what was clicked), so they are native listeners each control
 * attaches to its element once, reading the latest props.
 */

export interface FilterFieldProps {
  /** Its accessible name. */
  readonly label: string;
  readonly placeholder?: string;
  readonly value: string;
  readonly onInput: (value: string) => void;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  readonly type?: "search";
  /** Gets the input once it is placed. */
  readonly ref?: (input: HTMLInputElement) => void;
  /** A class beside `dt-filter`. */
  readonly class?: string;
  /** Before the field: an icon, or a word naming it. */
  readonly children?: Content;
}

/**
 * A panel's filter field (`.dt-filter`): the first one a panel draws is what "/" and Ctrl/Cmd+F focus. Escape in it
 * clears what is typed in it (`clearsOnEscape`) unless `onKeyDown` says otherwise. Draw it with `FilterField(h, { props })`.
 */
export const FilterField = view<FilterFieldProps>("FilterField", (h, props, model) => {
  const now = latest(model, "props", props);
  return h.label.class("dt-filter", props.class).children(
    props.children,
    h.input
      .attrs({ type: props.type, "aria-label": props.label, placeholder: props.placeholder, autocomplete: "off", spellcheck: "false" })
      .prop("value", props.value)
      .on("input", ({ value }) => (props.onInput(value), undefined))
      .onMount(
        ref<HTMLInputElement>((input) => {
          now().ref?.(input);
          const keydown = (event: KeyboardEvent) =>
            (
              now().onKeyDown ??
              clearsOnEscape(
                () => input.value,
                () => now().onInput(""),
              )
            )(event);
          input.addEventListener("keydown", keydown);
          return () => input.removeEventListener("keydown", keydown);
        }),
      ),
  );
});

export interface ChipsProps<T extends string> {
  readonly options: readonly { readonly id: T; readonly label: string }[];
  readonly value: T;
  readonly onChange: (value: T) => void;
}

/**
 * A choice of one among a few in a toolbar: a `.dt-chip` each, pressed (`aria-pressed`) while it is the value, typed by
 * its options' ids. Draw it with `Chips(h, { props })`. It is a function of the caller's `h`, not a component, so its
 * buttons sit in the caller's toolbar as siblings of its other controls, as a component's single root could not.
 */
export const Chips = <T extends string>(h: LiveH, { props }: { readonly props: ChipsProps<T> }): Content =>
  props.options.map((option) =>
    h.button
      .class("dt-chip")
      .attr("aria-pressed", String(props.value === option.id))
      .on("click", () => (props.onChange(option.id), undefined))
      .children(option.label),
  );

export interface TableColumn {
  readonly title: string;
  readonly class?: string;
  /** Its width, when its cells' content does not set it. */
  readonly width?: string;
}

export interface SelectableTableProps<T> {
  /** Its accessible name. */
  readonly label: string;
  /** A class beside `dt-table`. */
  readonly class?: string;
  readonly columns: readonly TableColumn[];
  readonly rows: readonly T[];
  /** A row's key: unique among the rows, and what `selected` and the handlers name it by. */
  readonly key: (row: T) => string;
  readonly selected: string | undefined;
  /** ↑ and ↓ select the row before or after. */
  readonly onSelect: (key: string) => void;
  /** Escape clears the selection: where the panel can close its details. */
  readonly onClear?: () => void;
  /** Enter or Space opens a row: one whose opening does more than select it. */
  readonly onOpen?: (key: string) => void;
  /** Shown in place of the rows while there are none. */
  readonly empty?: Content;
  /** A row's cells, drawn with the table's `h`. */
  readonly children: (h: LiveH, row: T, index: Accessor<number>) => Content;
  /**
   * Set it to keep what each row drew while its row, its key, and its selection stay the same, for a long table that
   * changes at its ends, such as a log. `children` is then called again only for a row that changed. Make `children`
   * once (in `owned`), since a new function draws every row again. It may read only its row: what it reads besides
   * (`index`, state) is as it was when the row was drawn.
   */
  readonly keepRows?: boolean;
}

type Cells = SelectableTableProps<unknown>["children"];

/** A row's element, its cells drawn by `children`. */
const tableRow = (h: LiveH, key: string, row: unknown, selected: boolean, children: Cells, index: number) => {
  const shown = String(selected);
  return h.tr
    .key(key)
    .attrs({ "data-row": "", "data-key": key, "data-selected": shown, "aria-selected": shown, tabindex: "-1" })
    .children(children(h, row, () => index));
};

/**
 * The index of the row a table draws now. A kept row (`h.lazy`) is handed it by reference, so a row that only moved
 * is not drawn again; one drawn reads it then.
 */
interface Place {
  index: number;
}
const keptRow = (h: LiveH, key: string, row: unknown, selected: boolean, children: Cells, place: Place) =>
  tableRow(h, key, row, selected, children, place.index);

const SelectableTableView = view<SelectableTableProps<unknown>>("SelectableTable", (h, props, model) => {
  const now = latest(model, "props", props);
  const place = owned(model, "place", (): Place => ({ index: 0 }));
  return h.table
    .class("dt-table", props.class)
    .attrs({ "aria-label": props.label, role: "grid", tabindex: "0" })
    .onMount(
      ref<HTMLTableElement>((table) => {
        const keydown = (event: KeyboardEvent) => {
          const current = now();
          rowKeys(current.onSelect, current.onClear, current.onOpen)(event as KeyboardEvent & { readonly currentTarget: HTMLElement });
        };
        // One listener for every row's click: the row is the one clicked in, of this table.
        const click = (event: MouseEvent) => {
          if (!(event.target instanceof Element)) return;
          const row = event.target.closest<HTMLElement>("tr[data-row]");
          if (row === null || row.closest("table") !== table) return;
          const control = event.target.closest("a, button");
          if (control !== null && row.contains(control)) return;
          const current = now();
          const key = row.dataset.key!;
          if (current.onOpen !== undefined) current.onOpen(key);
          else if (current.onClear !== undefined && current.selected === key) current.onClear();
          else current.onSelect(key);
        };
        table.addEventListener("keydown", keydown);
        table.addEventListener("click", click);
        return () => {
          table.removeEventListener("keydown", keydown);
          table.removeEventListener("click", click);
        };
      }),
    )
    .children(
      h.thead(
        h.tr(
          props.columns.map((column) => {
            const cell = h.th.attr("class", column.class);
            return (column.width === undefined ? cell : cell.style({ width: column.width })).children(column.title);
          }),
        ),
      ),
      h.tbody(
        props.rows.length === 0
          ? props.empty === undefined
            ? null
            : h.tr(h.td.attr("colspan", String(props.columns.length)).class("dt-muted").children(props.empty))
          : props.rows.map((row, index) => {
              const key = props.key(row);
              if (props.keepRows !== true) return tableRow(h, key, row, props.selected === key, props.children, index);
              place.index = index;
              return h.lazy(keptRow, key, row, props.selected === key, props.children, place);
            }),
      ),
    );
});

/**
 * A panel's table whose rows select (`.dt-table`, `role="grid"`), answering the keys as every panel's does (`rowKeys`).
 * A click on a row opens it (`onOpen`), or where nothing does, selects it, or clears the selection (`onClear`) when it
 * is the row selected. A click on a button or link in a row is that control's, as Enter on one is. Draw it with
 * `SelectableTable(h, { props })`; it is typed by its rows.
 */
export const SelectableTable = SelectableTableView as unknown as <T>(
  h: LiveH,
  options: { readonly key?: string; readonly props: SelectableTableProps<T> },
) => Content;
