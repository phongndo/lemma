import { usesPlan } from "@lemma/llm";
import type { ModelInfo, ModelRef, ThinkingLevel } from "@lemma/llm";
import { contextSize } from "./context-size.ts";
import { DEFAULT_THINKING, filterModels, thinkingLevels, Models, LlmActionIds, ModelPickerPart, ProviderLogo, ThinkingPickerPart } from "@lemma/llm/web";
import type { ModelPickerProps, ThinkingPickerProps } from "@lemma/llm/web";
import { Actions } from "@lemma/actions";
import type { PaletteItem } from "@lemma/actions";
import { SectionIds, SettingsGroups } from "@lemma/settings";
import type { SettingsEntry } from "@lemma/settings";
import { ComposerControls, PromptCommands, ThreadsActionIds } from "@lemma/threads";
import { defineWebPlugin, get, latest, local, peek, ref, set, ownSignal, Slots, view } from "@lemma/web";
import type { Accessor, Content, LiveH, LiveModel, Setter, SlotComponent } from "@lemma/web";
import { matchesKeys, withKeys } from "@lemma/web/keys";
import type { ModelsService } from "@lemma/llm/web";
import { CheckIcon, Icon, iconView, MenuItem, PlusIcon, Popover, SearchIcon, SettingRow, StarIcon } from "@lemma/look";
import type { Placement } from "@lemma/look";
import styles from "./model-picker.css?inline";

const LEVEL_LABEL: Record<ThinkingLevel, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/*
 * A popover draws its trigger, written with the picker's `h`, beside its menu, written with its own: parts in the
 * trigger take keys of their own, so the two never number the same part alike.
 */

/** A picker's menu handle, for its actions: the release it returns runs when the picker is no longer drawn. */
type Controller = (handle: { readonly open: () => void }) => () => void;

/**
 * Hands the popover's handle to `controller`, and keeps its release until the trigger's content goes: the picker
 * is drawn no longer. Attached to an element of the trigger, which mounts and unmounts with the popover.
 */
const controlled = (model: LiveModel, controller: Controller | undefined) => {
  const held = local<{ release: (() => void) | undefined }>(model, "controller", () => ({ release: undefined }));
  const hold =
    controller === undefined
      ? {}
      : {
          controller: (handle: { readonly open: () => void }) => {
            peek(held).release?.();
            peek(held).release = controller(handle);
          },
        };
  const release = ref(() => () => {
    const { release } = peek(held);
    peek(held).release = undefined;
    release?.();
  });
  return { hold, release };
};

/**
 * What a reasoning picker shows and sets: the level of the composer's model, or a setting's own (`ThinkingPickerPart`),
 * whose chip sits beside its model's in the same row. A picker is one or the other for as long as it is drawn.
 */
interface LevelChoice {
  readonly model: () => ModelInfo | undefined;
  readonly level: () => ThinkingLevel | undefined;
  readonly choose: (level: ThinkingLevel) => void;
  readonly besideModel: boolean;
}

const composerLevel = (models: ModelsService): LevelChoice => ({
  model: models.selected,
  level: models.thinking,
  choose: models.chooseThinking,
  besideModel: false,
});

const settingLevel = (models: ModelsService, own: ThinkingPickerProps): LevelChoice => ({
  model: () => models.models().find((model) => model.ref === own.model),
  level: () => own.value,
  choose: (level) => own.choose(level),
  besideModel: true,
});

interface ThinkingPickerProps_ {
  readonly models: ModelsService;
  readonly own?: ThinkingPickerProps;
  readonly placement?: Placement;
  readonly afterPick?: () => void;
  readonly controller?: Controller;
  readonly quiet?: boolean;
}

/**
 * The model's own reasoning levels; the composer's choice is remembered per model. `quiet`: in the composer's row,
 * after the model with a dot, its level alone, with no chevron. `own`: a setting's model and level instead. A view
 * function, drawn among its caller's children; `model` is the caller's, which keeps its menu's handle.
 */
const ThinkingPicker = (h: LiveH, model: LiveModel, props: ThinkingPickerProps_): Content => {
  const choice = props.own === undefined ? composerLevel(props.models) : settingLevel(props.models, props.own);
  const { model: selectedModel, level: effectiveThinking, choose: chooseThinking } = choice;
  const levels = thinkingLevels(selectedModel());
  const { hold, release } = controlled(model, props.controller);
  if (levels.length === 0) return null;
  return [
    props.quiet === true
      ? h.span.class("control-dot").attr("aria-hidden", "true").children("·")
      : choice.besideModel
        ? null
        : h.span.class("control-separator").attr("aria-hidden", "true"),
    Popover(h, {
      label: "Reasoning",
      tip: `Reasoning for ${selectedModel()?.name ?? "this model"}`,
      triggerClass: props.quiet === true ? "select-chip quiet" : "select-chip",
      menuClass: "thinking-menu",
      placement: props.placement ?? "top-start",
      ...hold,
      trigger: [
        props.quiet === true ? null : Icon(h, { name: "brain" }, { key: "trigger-brain" }),
        h.span.onMount(release).children(LEVEL_LABEL[effectiveThinking() ?? DEFAULT_THINKING]),
        Icon(h, { name: "chevron-down" }, { key: "trigger-chevron" }),
      ],
      children: (h, close) =>
        levels.map((level) =>
          MenuItem(
            h,
            {
              label: LEVEL_LABEL[level],
              checked: effectiveThinking() === level,
              close,
              run: () => {
                chooseThinking(level);
                props.afterPick?.();
              },
            },
            { key: level },
          ),
        ),
    }),
  ];
};

type Rail = "favorites" | "all" | string;

/** Stars or unstars the model highlighted in the menu, as a browser's bookmarks the page shown. */
const FAVORITE_KEYS = "mod+d";

/**
 * What a model picker shows and sets: the composer's preferred model, or a setting's own (`ModelPickerPart`). A picker
 * is one or the other for as long as it is drawn.
 */
interface ModelChoice {
  /** The model it names, of those available. */
  readonly selected: () => ModelInfo | undefined;
  /** The model chosen, which may be unavailable. */
  readonly wanted: () => ModelRef | undefined;
  readonly choose: (ref: ModelRef) => void;
}

const composerModel = (models: ModelsService): ModelChoice => ({ selected: models.selected, wanted: models.preferred, choose: models.choose });

const settingModel = (models: ModelsService, own: ModelPickerProps): ModelChoice => ({
  selected: () => models.models().find((model) => model.ref === own.value),
  wanted: () => own.value,
  choose: (ref) => own.choose(ref),
});

interface ModelPickerProps_ {
  readonly models: ModelsService;
  readonly own?: ModelPickerProps;
  readonly placement?: Placement;
  readonly afterPick?: () => void;
  readonly onProviders?: (() => void) | undefined;
  readonly controller?: Controller;
  /** In the composer's row: with no chevron. */
  readonly quiet?: boolean;
}

/** Picks the composer's preferred model, in the composer and in settings, or a setting's own (`own`). */
const ModelPicker = view<ModelPickerProps_>("ModelPicker", (h, props, model) => {
  const now = latest(model, "props", props);
  const { favorites: favoriteModels, toggleFavorite } = props.models;
  const choice = props.own === undefined ? composerModel(props.models) : settingModel(props.models, props.own);
  const { selected: selectedModel, choose: chooseModel } = choice;
  const query = local(model, "query", "");
  const railState = local<Rail>(model, "rail", "all");
  const { hold, release } = controlled(model, props.controller);
  const providerName = (id: string) => props.models.providers().find((provider) => provider.id === id)?.name ?? id;
  /** Providers whose requests use the person's plan, not a price per token. */
  const onPlan = () =>
    new Set(
      props.models
        .providers()
        .filter(usesPlan)
        .map((provider) => provider.id),
    );
  const providers = () => [...new Set(props.models.models().map((model) => model.provider))];
  /** The rail, while it has something to choose between: providers, or favorites besides all. */
  const railShown = () => providers().length > 1 || favoriteModels().length > 0;
  // The last favorite unstarred (its star, or the favorite keys) takes the favorites with it: the list goes on to all.
  const rail = (): Rail => {
    const at = get(railState);
    if (at !== "favorites" || favoriteModels().length > 0) return at;
    queueMicrotask(() => set(railState, (now) => (now === "favorites" && favoriteModels().length === 0 ? "all" : now)));
    return "all";
  };
  const setRail = (next: Rail) => set(railState, next);
  /** Mixed lists name the provider, as one model may come from several. */
  const mixed = () => providers().length > 1 && (get(query).trim() !== "" || rail() === "all" || rail() === "favorites");
  const shown = (): readonly ModelInfo[] => {
    // Searching always covers every model.
    if (get(query).trim() !== "") return filterModels(props.models.models(), get(query)).flatMap((group) => group.models);
    if (rail() === "favorites") {
      const byRef = new Map(props.models.models().map((model) => [model.ref, model]));
      return favoriteModels().flatMap((ref) => byRef.get(ref) ?? []);
    }
    if (rail() === "all") return props.models.models();
    return props.models.models().filter((model) => model.provider === rail());
  };
  const label = selectedModel()?.name ?? (choice.wanted() !== undefined && props.models.modelsLoaded() ? "Model unavailable" : "Choose a model");
  const pick = (ref: ModelRef, close: () => void) => {
    chooseModel(ref);
    close();
    props.afterPick?.();
  };
  const railKeys = (event: KeyboardEvent) => {
    if (!railShown() || get(query) !== "" || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    const keys: Rail[] = [...(favoriteModels().length > 0 ? ["favorites"] : []), "all", ...providers()];
    const index = keys.indexOf(rail());
    event.preventDefault();
    setRail(keys[(index + (event.key === "ArrowRight" ? 1 : -1) + keys.length) % keys.length]!);
  };
  /** What an empty list offers, connecting a provider, which Enter takes while nothing shows; none while the favorites are empty. */
  const emptyAction = () => (props.models.models().length > 0 && rail() === "favorites" && get(query) === "" ? undefined : props.onProviders);
  // The search field's keys, before the menu's (`Popover`): Enter with nothing to pick takes what the empty list offers,
  // the favorite keys star the highlighted model, and the arrows move along the rail.
  const searchKeys = (event: KeyboardEvent, input: HTMLInputElement, close: () => void) => {
    if (event.isComposing) return;
    if (event.key === "Enter" && shown().length === 0) {
      const open = emptyAction();
      if (open === undefined) return;
      event.preventDefault();
      close();
      open();
      return;
    }
    if (matchesKeys(FAVORITE_KEYS, event)) {
      const ref = input.closest(".model-menu")?.querySelector<HTMLElement>('.model-row[data-active="true"]')?.dataset.ref;
      if (ref === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      toggleFavorite(ref);
      return;
    }
    railKeys(event);
  };
  const keys = latest(model, "keys", searchKeys);
  const railButton = (h: LiveH, key: string, active: boolean, name: string, to: Rail, content: Content) =>
    h.button
      .key(key)
      .class("rail-item", active && "active")
      .attrs({ type: "button", tabindex: "-1", "aria-label": name, "data-tip": name })
      .on("click", () => {
        set(query, "");
        setRail(to);
        return undefined;
      })
      .children(content);
  const offer = (h: LiveH, text: string, close: () => void) => {
    const open = props.onProviders;
    return open === undefined
      ? null
      : h.button
          .class("link-button")
          .attr("type", "button")
          .on("click", () => {
            close();
            open();
            return undefined;
          })
          .children(text);
  };
  const menu = (h: LiveH, close: () => void): Content => {
    const closing = latest(model, "close", close);
    const list = shown();
    const favorites = new Set(favoriteModels());
    const typed = get(query);
    const at = rail();
    // Worked out once a draw, not once a row: a list may hold a thousand models.
    const listed = new Map(props.models.providers().map((provider) => [provider.id, provider]));
    const nameOf = (id: string) => listed.get(id)?.name ?? id;
    const plan = onPlan();
    const mix = mixed();
    const selectedRef = selectedModel()?.ref;
    return [
      h.label.class("model-search").children(
        SearchIcon(h),
        h.input
          .attrs({ placeholder: "Search models", "aria-label": "Search models", autocomplete: "off", spellcheck: "false", "data-autofocus": "" })
          .prop("value", typed)
          .on("input", ({ value }) => (set(query, value), undefined))
          .onMount(
            ref<HTMLInputElement>((input) => {
              const keydown = (event: KeyboardEvent) => keys()(event, input, closing());
              input.addEventListener("keydown", keydown);
              return () => input.removeEventListener("keydown", keydown);
            }),
          ),
        // Another provider's models: connecting one is a step away.
        props.onProviders === undefined
          ? null
          : h.button
              .class("icon-button model-connect")
              .attrs({ type: "button", tabindex: "-1", "aria-label": "Connect a provider", "data-tip": "Connect a provider" })
              .on("click", () => {
                close();
                now().onProviders?.();
                return undefined;
              })
              .children(PlusIcon(h)),
      ),
      h.div.class("model-body", !railShown() && "no-rail").children(
        railShown()
          ? h.nav
              .class("model-rail")
              .attr("aria-label", "Providers")
              .children(
                favorites.size > 0
                  ? railButton(h, "favorites", typed === "" && at === "favorites", "Favorites", "favorites", StarIcon(h, { filled: true }))
                  : null,
                railButton(h, "all", typed !== "" || at === "all", "All models", "all", h.span.class("rail-all").children("All")),
                h.div.key("sep").class("rail-sep"),
                providers().map((provider) =>
                  railButton(
                    h,
                    `provider:${provider}`,
                    typed === "" && at === provider,
                    nameOf(provider),
                    provider,
                    ProviderLogo(h, { id: provider, name: nameOf(provider), custom: listed.get(provider)?.logo }, { key: provider }),
                  ),
                ),
              )
          : null,
        h.div
          .class("model-list")
          .attr("role", "listbox")
          .children(
            list.map((each) => {
              const selected = selectedRef === each.ref;
              const favorite = favorites.has(each.ref);
              const provider = nameOf(each.provider);
              const details = [
                provider,
                `${contextSize(each.contextWindow)} context`,
                ...(each.reasoning ? ["Reasoning"] : []),
                ...(each.input.includes("image") ? ["Image input"] : []),
                ...(plan.has(each.provider) ? ["Included in your plan"] : []),
              ].join(" · ");
              return h.div
                .key(each.ref)
                .class("model-row menu-item")
                .attrs({ role: "option", "aria-selected": String(selected), "aria-description": details, "data-ref": each.ref })
                .on("click", () => (pick(each.ref, close), undefined))
                .children(
                  h.span.class("model-name tw:truncate").attr("data-tip", details).children(each.name),
                  mix ? h.span.class("model-provider tw:truncate").children(provider) : null,
                  h.span.class("model-current").children(selected ? CheckIcon(h) : null),
                  // Only the innermost handler hears a click: the star's does not pick the row.
                  h.button
                    .class("model-star", favorite && "on")
                    .attrs({
                      type: "button",
                      tabindex: "-1",
                      "aria-label": favorite ? `Unfavorite ${each.name}` : `Favorite ${each.name}`,
                      "data-tip": withKeys(favorite ? "Unfavorite" : "Favorite", FAVORITE_KEYS),
                    })
                    .on("click", () => (toggleFavorite(each.ref), undefined))
                    .children(StarIcon(h, { filled: favorite })),
                );
            }),
            list.length === 0
              ? h.div
                  .class("picker-empty")
                  .children(
                    props.models.models().length === 0
                      ? ["No models yet. ", offer(h, "Log in to a provider", close)]
                      : at === "favorites" && typed === ""
                        ? "Star a model to keep it here"
                        : ["No matching models. ", offer(h, "Connect another provider", close)],
                  )
              : null,
          ),
      ),
    ];
  };

  return Popover(h, {
    label: "Model",
    tip: selectedModel() === undefined ? "Model" : `${providerName(selectedModel()!.provider)} · ${selectedModel()!.id}`,
    triggerClass: props.quiet === true ? "select-chip quiet" : "select-chip",
    placement: props.placement ?? "top-start",
    menuClass: "model-menu",
    onOpen: () => {
      set(query, "");
      const current = selectedModel();
      setRail(favoriteModels().length > 0 && (current === undefined || favoriteModels().includes(current.ref)) ? "favorites" : (current?.provider ?? "all"));
    },
    ...hold,
    trigger: [h.span.class("picker-label").onMount(release).children(label), Icon(h, { name: "chevron-down" }, { key: "trigger-chevron" })],
    children: menu,
  });
});

/**
 * Each provider's logo as a component, for the palette's rows, which draw an item's icon with no props. Made in the
 * plugin's setup, they go with it. One per provider: a new name or logo replaces its component.
 */
const makeLogos = () => {
  const logos = new Map<string, { readonly name: string; readonly custom: string | undefined; readonly component: SlotComponent }>();
  return (id: string, name: string, custom: string | undefined): SlotComponent => {
    const found = logos.get(id);
    if (found !== undefined && found.name === name && found.custom === custom) return found.component;
    const component = view(`ProviderLogo:${id}`, (h) => ProviderLogo(h, { id, name, custom }));
    logos.set(id, { name, custom, component });
    return component;
  };
};

/**
 * The model and reasoning pickers: in the composer's toolbar, in General
 * settings, and behind "Switch model…"; and for another plugin's setting
 * (`ModelPickerPart`, `ThinkingPickerPart`).
 */
export default defineWebPlugin({
  id: "llm.model-picker",
  styles,
  requires: { models: Models, slots: Slots },
  setup: ({ models, slots }, plugin) => {
    const logoView = makeLogos();
    // The composer's pickers, opened by their actions while they are drawn (the reasoning one, while the model reasons).
    const [open, setOpen] = ownSignal<(() => void) | undefined>(undefined);
    const [openThinking, setOpenThinking] = ownSignal<(() => void) | undefined>(undefined);
    const keep =
      (current: Accessor<(() => void) | undefined>, change: Setter<(() => void) | undefined>): Controller =>
      (handle) => {
        change(() => handle.open);
        return () => {
          if (current() === handle.open) change(undefined);
        };
      };
    const keepOpen = keep(open, setOpen);
    const keepThinking = keep(openThinking, setOpenThinking);
    /** Other plugins' actions, run when they exist: focus the prompt, open the providers settings. */
    const runAction = (id: string) => slots.get(Actions, id)?.run();
    const providers = () => (slots.get(Actions, LlmActionIds.providers) === undefined ? undefined : () => runAction(LlmActionIds.providers));
    const focusComposer = () => runAction(ThreadsActionIds.focusComposer);
    const add = plugin.onCleanup;
    add(
      slots.add(ComposerControls, {
        id: "model",
        component: view("ComposerModel", (h) =>
          ModelPicker(h, { props: { quiet: true, models, afterPick: focusComposer, onProviders: providers(), controller: keepOpen } }),
        ),
      }),
    );
    add(
      slots.add(ComposerControls, {
        id: "thinking",
        order: 10,
        component: view("ComposerThinking", (h, _, model) =>
          ThinkingPicker(h, model, { quiet: true, models, afterPick: focusComposer, controller: keepThinking }),
        ),
      }),
    );
    add(
      slots.add(ModelPickerPart, {
        id: "model-picker",
        phase: "default",
        component: view<ModelPickerProps>("ModelPickerDefault", (h, props) =>
          ModelPicker(h, { props: { models, own: props, placement: "bottom-end", onProviders: providers() } }),
        ),
      }),
    );
    add(
      slots.add(ThinkingPickerPart, {
        id: "thinking-picker",
        phase: "default",
        component: view<ThinkingPickerProps>("ThinkingPickerDefault", (h, props, model) =>
          ThinkingPicker(h, model, { models, own: props, placement: "bottom-end" }),
        ),
      }),
    );
    /** The models `query` names: the one with that ref first, then those a search finds, in the picker's order. */
    const modelsFor = (query: string) => {
      const exact = models.models().filter((model) => model.ref === query);
      return [...exact, ...filterModels(models.models(), query).flatMap((group) => group.models.filter((model) => model.ref !== query))];
    };
    const brain = iconView("brain");
    add(
      slots.add(PromptCommands, {
        id: "model",
        order: 29,
        description: "Choose the model, by its id or a search",
        icon: brain,
        args: [
          {
            name: "model",
            // As `run` chooses: the model with that ref, then those a search finds, in the picker's order.
            ranked: true,
            values: ({ query }) => {
              const current = models.selected()?.ref;
              return modelsFor(query).map((model) => ({ value: model.ref, detail: model.ref === current ? `${model.name} · current` : model.name }));
            },
          },
        ],
        run: ({ text }) => {
          const found = modelsFor(text)[0];
          if (found === undefined) throw new Error(models.models().length === 0 ? "No models yet: log in to a provider" : `No model matches “${text}”`);
          models.choose(found.ref);
        },
      }),
    );
    add(
      slots.add(PromptCommands, {
        id: "thinking",
        order: 30,
        description: "Set how hard the model reasons",
        icon: brain,
        args: [
          {
            name: "level",
            values: () => {
              const current = models.thinking() ?? DEFAULT_THINKING;
              return thinkingLevels(models.selected()).map((level) => ({ value: level, ...(level === current ? { detail: "current" } : {}) }));
            },
          },
        ],
        run: ({ args }) => {
          const levels = thinkingLevels(models.selected());
          const name = models.selected()?.name ?? "The selected model";
          if (levels.length === 0) throw new Error(`${name} has no reasoning levels`);
          const level = levels.find((candidate) => candidate === args[0]?.toLowerCase());
          if (level === undefined) throw new Error(`Choose one of ${levels.join(", ")} for ${name}`);
          models.chooseThinking(level);
        },
      }),
    );
    const providerOf = (id: string) => models.providers().find((provider) => provider.id === id);
    /** The models as the palette lists them: starred first, each with its provider's logo and name. */
    const modelItems = (): PaletteItem[] => {
      const starred = new Set(models.favorites());
      const all = models.models();
      return [...all.filter((model) => starred.has(model.ref)), ...all.filter((model) => !starred.has(model.ref))].map((model) => {
        const provider = providerOf(model.provider);
        const name = provider?.name ?? model.provider;
        return {
          key: `model:${model.ref}`,
          title: model.name,
          detail: name,
          keywords: [name, model.id, ...(starred.has(model.ref) ? ["starred", "favorite"] : [])],
          icon: logoView(model.provider, name, provider?.logo),
          current: models.selected()?.ref === model.ref,
          run: () => models.choose(model.ref),
        };
      });
    };
    add(
      slots.add(Actions, {
        id: "model-picker.open",
        order: 2,
        title: "Switch model…",
        category: "Model",
        keywords: ["provider", "llm"],
        icon: brain,
        // As Codex and T3 Code have it.
        keys: "mod+shift+m",
        when: () => open() !== undefined,
        // In the palette, a page of the models, starred first; its keys open the composer's picker.
        page: () => ({ title: "Model", items: modelItems }),
        run: () => open()?.(),
      }),
    );
    add(
      slots.add(Actions, {
        id: "model-picker.thinking",
        order: 2,
        title: "Switch reasoning level…",
        category: "Model",
        keywords: ["thinking", "effort"],
        icon: brain,
        // As T3 Code has it: E for effort.
        keys: "mod+shift+e",
        when: () => openThinking() !== undefined,
        page: () => ({
          title: "Reasoning",
          items: () =>
            thinkingLevels(models.selected()).map((level): PaletteItem => ({
              key: `thinking:${level}`,
              title: LEVEL_LABEL[level],
              current: level === (models.thinking() ?? DEFAULT_THINKING),
              run: () => models.chooseThinking(level),
            })),
        }),
        run: () => openThinking()?.(),
      }),
    );
    // Made once: the same entries keep their rows (`SettingsGroup.entries`).
    const entries: readonly SettingsEntry[] = [
      {
        text: "Model provider llm default",
        view: view("ModelSetting", (h) =>
          SettingRow(h, {
            title: "Model",
            description: "Used for every prompt until you pick another here or in the composer.",
            children: ModelPicker(h, { props: { models, placement: "bottom-end", onProviders: providers() } }),
          }),
        ),
      },
      {
        text: "Reasoning thinking effort level",
        view: view("ReasoningSetting", (h, _, model) =>
          SettingRow(h, {
            title: "Reasoning",
            description: "How hard the model thinks. Remembered for each model.",
            children:
              models.selected()?.reasoning === true
                ? ThinkingPicker(h, model, { models, placement: "bottom-end" })
                : h.span.class("muted small").children("Not offered by this model"),
          }),
        ),
      },
    ];
    add(
      slots.add(SettingsGroups, {
        id: "model-picker",
        section: SectionIds.general,
        title: "New threads",
        entries: () => entries,
      }),
    );
  },
});
