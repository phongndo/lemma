import { SectionIds, SettingsGroups, configSetting } from "@lemma/settings";
import type { ConfigSetting, SettingsEntry } from "@lemma/settings";
import { SettingRow, Toggle } from "@lemma/look";
import { HostPlugins, Notify, Slots, defineWebPlugin, get, latest, local, owned, ref, set, view } from "@lemma/web";
import styles from "./web.css?inline";

const ID = "agent.loop";

interface CountProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly unit: string;
  readonly onChange: (value: number) => void;
}

let hints = 0;

/**
 * A whole number at least `min`, saved on Enter or on leaving the field. One that is not says so under the field while
 * it has the focus (Enter keeps it there), and leaving it goes back to what is set.
 *
 * The field is not controlled: a number field's `value` is empty while what is typed is not yet a number (`1e`), and
 * writing that back would wipe it. Its value is written when the setting's changes, as it was given.
 */
const Count = view<CountProps>("Count", (h, props, model) => {
  const now = latest(model, "props", props);
  const hint = local(model, "hint", () => `agent-count-hint-${++hints}`);
  const invalid = local(model, "invalid", false);
  /** The field, once placed, and the value last written to it. */
  const field = owned(model, "field", (): { input: HTMLInputElement | undefined; shown: number | undefined } => ({ input: undefined, shown: undefined }));
  if (field.input !== undefined && field.shown !== props.value) {
    field.input.value = String(props.value);
    field.shown = props.value;
  }
  const valid = (input: HTMLInputElement) => input.value.trim() !== "" && Number.isInteger(Number(input.value)) && Number(input.value) >= now().min;
  return h.label.class("agent-count").children(
    h.input
      .class("field")
      .attrs({
        type: "number",
        inputmode: "numeric",
        min: String(props.min),
        step: "1",
        "aria-label": props.label,
        "aria-invalid": String(get(invalid)),
        "aria-describedby": get(invalid) ? get(hint) : undefined,
      })
      .onMount(
        ref<HTMLInputElement>((input) => {
          field.input = input;
          field.shown = now().value;
          input.value = String(now().value);
          const commit = () => {
            set(invalid, false);
            if (valid(input)) now().onChange(Number(input.value));
            else input.value = String(now().value);
          };
          // A blank field is one being typed in: it says nothing until Enter.
          const typed = () => set(invalid, input.value.trim() !== "" && !valid(input));
          // A native listener: Escape stops going further only when it undoes an edit.
          const keydown = (event: KeyboardEvent) => {
            if (event.key === "Enter") {
              if (valid(input)) input.blur();
              else set(invalid, true);
            }
            if (event.key === "Escape") {
              // Undoing an edit is all it does; with none, it closes what is open, as Escape does.
              if (input.value !== String(now().value)) {
                event.preventDefault();
                event.stopPropagation();
              }
              input.value = String(now().value);
              input.blur();
            }
          };
          input.addEventListener("input", typed);
          input.addEventListener("keydown", keydown);
          input.addEventListener("blur", commit);
          return () => {
            field.input = undefined;
            input.removeEventListener("input", typed);
            input.removeEventListener("keydown", keydown);
            input.removeEventListener("blur", commit);
          };
        }),
      ),
    h.span.class("muted").children(props.unit),
    get(invalid) ? h.span.attr("id", get(hint)).class("agent-count-hint").children(`A whole number, ${props.min} or more`) : null,
  );
});

/**
 * `agent.loop`'s web half: its settings, in General › Agent, read from its host half's row and written to it as the
 * Plugins page would. Each change restarts the loop, which suspends running turns and resumes them.
 */
export default defineWebPlugin({
  id: ID,
  styles,
  requires: { host: HostPlugins, notify: Notify, slots: Slots },
  setup: ({ host, notify, slots }) => {
    const maxSteps = configSetting<number>(host, notify, ID, "maxSteps");
    const maxRunning = configSetting<number>(host, notify, ID, "maxRunning");
    const keepCancelled = configSetting<boolean>(host, notify, ID, "keepCancelled");
    /** An entry while its plugin's row has the field. */
    const shown = <T>(setting: ConfigSetting<T>, entry: SettingsEntry) => (setting.value() === undefined ? [] : [entry]);
    // Each row made once, so a change made in it (which `shown` reads) leaves it drawn, with focus where it was.
    const steps: SettingsEntry = {
      text: "Agent steps per turn max steps model calls limit",
      view: view("StepsRow", (h) =>
        SettingRow(h, {
          title: "Steps per turn",
          description: "Model calls one turn may make before it stops to ask you to go on.",
          children: Count(h, { props: { label: "Steps per turn", value: maxSteps.value() ?? 0, min: 1, unit: "steps", onChange: maxSteps.set } }),
        }),
      ),
    };
    const running: SettingsEntry = {
      text: "Agent turns at once concurrent parallel threads running max running",
      view: view("RunningRow", (h) =>
        SettingRow(h, {
          title: "Turns at once",
          description: "Threads whose turns run together; another waits for one to end.",
          children: Count(h, { props: { label: "Turns at once", value: maxRunning.value() ?? 0, min: 1, unit: "turns", onChange: maxRunning.set } }),
        }),
      ),
    };
    const keep: SettingsEntry = {
      text: "Agent keep stopped replies cancelled interrupted text context",
      view: view("KeepRow", (h) =>
        SettingRow(h, {
          title: "Keep stopped replies",
          description: "When you stop a reply, what it had written stays in what the model reads next, as you read it.",
          children: Toggle(h, { label: "Keep stopped replies", checked: keepCancelled.value() ?? true, onChange: keepCancelled.set }),
        }),
      ),
    };
    slots.add(SettingsGroups, {
      id: "agent.loop",
      order: 40,
      section: SectionIds.general,
      title: "Agent",
      entries: () => [...shown(maxSteps, steps), ...shown(maxRunning, running), ...shown(keepCancelled, keep)],
    });
  },
});
