import { Schema } from "effect";
import type { AuthType, ProviderInfo, SignIn } from "@lemma/llm";
import {
  customProviderSpec,
  describeProvider,
  fromEnv,
  providerBrand,
  providerGroups,
  providerText,
  Models,
  ProviderRowPart,
  LlmActionIds,
  ProviderLogo,
  ProviderPending,
  ProviderRowView,
} from "@lemma/llm/web";
import type { AuthFilter, CustomProviderDraft, ProviderRowProps } from "@lemma/llm/web";
import { Actions } from "@lemma/actions";
import { dialogOpen, Dialogs, Layers } from "@lemma/frame";
import { Settings, SettingsGroups, SettingsSections } from "@lemma/settings";
import type { SettingsEntry } from "@lemma/settings";
import { ComposerNotices, ErrorActions } from "@lemma/threads";
import {
  Notify,
  Slots,
  WebPlugins,
  afterDraw,
  batch,
  currentOwner,
  defineWebPlugin,
  effect,
  get,
  memo,
  on,
  perform,
  provide,
  ref,
  root,
  set,
  ownSignal,
  stateOf,
  untrack,
  view,
} from "@lemma/web";
import { ConnectProvider, errorAction } from "./error-action.ts";
import type { LiveH } from "@lemma/web";
import { Dialog, FilterIcon, iconView, KeyIcon, MenuItem, pickSvg, PlusIcon, Popover, SearchField, Spinner, XIcon } from "@lemma/look";
import { makeConnectDialog } from "./connect.ts";
import { makeCustomProviderDialog } from "./custom.ts";
import {
  cancelled,
  CONNECT_DIALOG,
  CUSTOM_DIALOG,
  ended,
  heard,
  hiddenOwn,
  idle,
  live,
  LOGOUT_DIALOG,
  offered,
  pruneDropped,
  quietKeyLost,
  shownOwn,
} from "./state.ts";
import type { Connect, Dropped } from "./state.ts";
import styles from "./providers.css?inline";

const SECTION = "providers";
const GROUPS = ["Results", "Connected", "Popular", "All providers"];

type Method = ProviderInfo["auth"][number];

/** A way in, as a menu item says it: the host's name for a sign-in (`Sign in with ChatGPT`, `GitHub Copilot`). */
const methodLabel = (method: Method) =>
  method.type === "api_key" ? "Paste an API key" : /^sign in/i.test(method.name) ? method.name : `Sign in with ${method.name}`;

const FILTERS: readonly { value: AuthFilter; label: string }[] = [
  { value: "all", label: "All providers" },
  { value: "oauth", label: "Sign in with a subscription" },
  { value: "api_key", label: "Paste an API key" },
];

/** What a custom provider's menus offer besides connecting. */
interface CustomActions {
  readonly changeLogo: (provider: ProviderInfo) => void;
  readonly removeLogo: (provider: ProviderInfo) => void;
  readonly remove: (provider: ProviderInfo) => void;
}

/** A custom provider's own items, after a menu's others, drawn with the menu's `h`. */
const customItems = (
  h: LiveH,
  props: {
    readonly provider: ProviderInfo;
    readonly custom: CustomActions;
    readonly close: () => void;
  },
) => [
  h.div.class("menu-sep"),
  MenuItem(h, {
    label: "Change logo…",
    close: props.close,
    run: () => props.custom.changeLogo(props.provider),
  }),
  props.provider.logo === undefined
    ? null
    : MenuItem(h, {
        label: "Remove logo",
        close: props.close,
        run: () => props.custom.removeLogo(props.provider),
      }),
  MenuItem(h, {
    label: "Remove provider",
    close: props.close,
    run: () => props.custom.remove(props.provider),
    danger: true,
  }),
];

/** Asks before logging out, saying what goes (Lemma's copy) and what stays (the key or the sign-in, with the provider). */
const LogoutDialog = view<{
  readonly provider: ProviderInfo;
  readonly logout: () => void;
  readonly close: () => void;
}>("LogoutDialog", (h, props) => {
  const signedIn = props.provider.source === "OAuth";
  const keyUrl = providerBrand(props.provider.id).keyUrl;
  return Dialog(h, {
    title: `Log out of ${props.provider.name}?`,
    onClose: props.close,
    footer: [
      h.button
        .class("button")
        .attr("data-autofocus", "")
        .on("click", () => (props.close(), undefined))
        .children("Cancel"),
      h.button
        .class("button button-danger")
        .on("click", () => {
          props.logout();
          props.close();
          return undefined;
        })
        .children("Log out"),
    ],
    children: [
      h.p
        .class("dialog-detail")
        .children(
          signedIn
            ? `Lemma forgets this sign-in${props.provider.account === undefined ? "" : ` (${props.provider.account})`} and stops using it.`
            : "Lemma forgets the API key it stored on the host and stops using it.",
        ),
      h.p.class("dialog-detail muted").children(
        signedIn
          ? `${props.provider.name} may still list Lemma as connected until you remove it from your account's connected apps.`
          : keyUrl === undefined
            ? `The key itself works until you delete it in your ${props.provider.name} account.`
            : [
                "The key itself works until you delete it at ",
                h.a
                  .attrs({
                    href: keyUrl,
                    target: "_blank",
                    rel: "noopener noreferrer",
                  })
                  .children(new URL(keyUrl).host),
                ".",
              ],
      ),
    ],
  });
});

/** The last row: any endpoint that speaks a known wire API, such as Ollama or a company gateway. */
/** The row that adds a provider of the user's; its form is a dialog. */
const customProviderRow = (h: LiveH, open: () => void) =>
  h.div.class("setting-row provider").children(
    h.span.class("setting-lead").children(h.span.class("provider-mark").attr("aria-hidden", "true").children(PlusIcon(h))),
    h.span
      .class("setting-text provider-info")
      .children(
        h.span.class("setting-title provider-name").children("Custom provider"),
        h.span.class("setting-desc provider-desc tw:truncate").children("Any OpenAI-, Anthropic-, or Gemini-compatible endpoint, like Ollama or a gateway"),
      ),
    h.span.class("setting-control").children(
      h.button
        .class("button small provider-connect")
        .on("click", () => (open(), undefined))
        .children("Add"),
    ),
  );

const ProvidersConfig = Schema.Struct({
  logos: Schema.optional(Schema.Record(Schema.String, Schema.String)).annotate({
    title: "Custom provider logos to move",
    description: "Logos an earlier version kept here, by provider id. They move to their providers (the llm plugin's config) on start.",
  }),
});

/**
 * Model providers: connect one by signing in with a subscription or pasting an
 * API key, or add your own, each in a dialog. The connect dialog shows any
 * login's questions. One started from another client shows when the person opens it from its notice. A search at the
 * top narrows the list; popular ways to start
 * come first. Opened from the chat's notice (or the palette) with nothing set
 * up, it says why and closes once a provider is connected.
 */
export default defineWebPlugin({
  id: "llm.providers",
  styles,
  config: ProvidersConfig,
  requires: {
    dialogs: Dialogs,
    models: Models,
    settings: Settings,
    slots: Slots,
    notify: Notify,
    webPlugins: WebPlugins,
  },
  setup: ({ dialogs, models, settings, slots, notify, webPlugins }, plugin) => {
    const moving = Object.entries(plugin.config.logos ?? {});
    let moved = moving.length === 0;
    effect(() => {
      if (moved || !models.providersLoaded()) return;
      moved = true;
      void (async () => {
        for (const [id, svg] of moving) {
          const provider = models.providers().find((candidate) => candidate.id === id && candidate.custom);
          if (provider !== undefined && provider.logo === undefined) await models.setLogo(provider, svg);
        }
        // Clearing this plugin's own config restarts it, so it comes last.
        const self = webPlugins.list().find((candidate) => candidate.id === plugin.id);
        if (self !== undefined) await webPlugins.setConfig(self, { logos: null });
      })().catch((error) => notify.report(error, "Could not move custom provider logos"));
    });
    const [welcome, setWelcome] = ownSignal(false);
    const [query, setQuery] = ownSignal("");
    const [filter, setFilter] = ownSignal<AuthFilter>("all");
    /** The provider whose row takes focus back once this client's sign-in to it ends. */
    const [returning, setReturning] = ownSignal<string | undefined>(undefined);
    effect(
      on(
        settings.section,
        (section) => {
          if (section === undefined) setWelcome(false);
          if (section !== SECTION) {
            setQuery("");
            setFilter("all");
            setReturning(undefined);
          }
        },
        { defer: true },
      ),
    );
    // The plugin's own: they end when it stops.
    const owner = currentOwner()!;
    /** The login this page started (`Connect`): shown in the connect dialog until it ends or is cancelled. */
    const connect = stateOf<Connect>(owner, idle);
    /** Numbers this page's logins: only a login's own end moves `connect` back to Idle. */
    let logins = 0;
    /** Sign-ins this page closed: their dialog closes at once, before the host lists them ended. */
    const dropped = stateOf<Dropped>(owner, new Map());
    /** Sign-ins the person dismissed from the notice here: they run on, and a later one to the provider shows. */
    const setAside = stateOf<Dropped>(owner, new Map());
    // Each goes once the host has ended its sign-in, or no longer lists it.
    effect(() => {
      const signIns = models.signIns();
      for (const kept of [dropped, setAside]) {
        const now = get(kept);
        const next = pruneDropped(now, signIns);
        if (next !== now) untrack(() => set(kept, next));
      }
    });
    const running = (provider: string) => {
      const signIn = live(models.signIns(), provider);
      return signIn !== undefined && get(dropped).get(provider) === signIn.startedAt ? undefined : signIn;
    };
    /**
     * What the connect dialog shows for `id`: this page's login to it while it starts or runs, else a sign-in to it
     * another client started, while it runs. Undefined: nothing, and its opening closes.
     */
    const connectFor = (id: string): { readonly provider: ProviderInfo; readonly method?: string; readonly own: boolean } | undefined => {
      const now = get(connect);
      const own = shownOwn(now);
      if (own?.provider.id === id) return { ...own, own: true };
      if (hiddenOwn(now) === id || running(id) === undefined) return undefined;
      const provider = models.providers().find((candidate) => candidate.id === id);
      return provider === undefined ? undefined : { provider, own: false };
    };
    /**
     * Opens the connect dialog for `id`'s sign-in, in place of whichever shows. Opened for this page's login, it closes
     * as that login's call ends. Opened for another client's, it closes as the host ends it.
     */
    const openConnect = (id: string) => {
      const own = shownOwn(untrack(() => get(connect)))?.provider.id === id;
      dialogs.open(CONNECT_DIALOG, {
        subject: id,
        holds: () => {
          const shown = connectFor(id);
          return shown !== undefined && shown.own === own;
        },
      });
    };
    // This page's own login opens its dialog as it starts, the person's click, and again once a quiet one asks the
    // person anything. A sign-in another client started never opens it of itself: a notice offers it (`offered`).
    effect(
      on(
        () => shownOwn(get(connect))?.provider.id,
        (id, before) => {
          if (id !== undefined && id !== before) openConnect(id);
        },
      ),
    );
    const MOVED_ON = "The sign-in moved on before your answer reached it";
    // This page's login moves on as the host lists its sign-in: a quiet key answers its step once, and is gone.
    effect(() => {
      const now = get(connect);
      const next = heard(now, models.signIns());
      if (next.connect === now) return;
      untrack(() => {
        set(connect, next.connect);
        const sent = next.answer;
        if (sent === undefined || next.connect._tag === "Idle") return;
        const { seq } = next.connect;
        models.answerSignIn(sent.signIn, sent.value).catch((error) => {
          // It did not reach the host: the dialog shows the sign-in, which asks the person for a key.
          set(connect, (later) => quietKeyLost(later, seq, sent.signIn.startedAt));
          notify.report(error, MOVED_ON);
        });
      });
    });
    /**
     * Starts a login to `provider`, with the connect dialog for it, or with `key` to answer its key step quietly. One
     * runs at a time: undefined when another this page started runs, else whether the provider connected.
     */
    const login = async (provider: ProviderInfo, type: AuthType, options: { readonly key?: string } = {}): Promise<boolean | undefined> => {
      if (untrack(() => get(connect))._tag !== "Idle" || models.loggingIn() !== undefined) return undefined;
      const seq = ++logins;
      if (options.key !== undefined) set(connect, { _tag: "QuietKey", seq, provider, key: options.key });
      else {
        const method = provider.auth.find((candidate) => candidate.type === type);
        // "Sign in with GitHub Copilot" under "Connect GitHub Copilot" says nothing new.
        const label = method === undefined || method.name === provider.name ? undefined : type === "api_key" ? "API key" : methodLabel(method);
        set(connect, { _tag: "Starting", seq, provider, method: label });
        setReturning(provider.id);
      }
      try {
        const ok = await models.login(provider, type);
        if (ok && welcome() && models.configured()) settings.open(undefined);
        return ok;
      } finally {
        set(connect, (now) => ended(now, seq));
      }
    };
    // Its dialogs go with it.
    plugin.onCleanup(() => {
      const now = dialogs.state();
      if (now._tag === "Open" && (now.id === CONNECT_DIALOG || now.id === CUSTOM_DIALOG || now.id === LOGOUT_DIALOG)) dialogs.close(now.seq);
    });
    const cancelConnect = (provider: ProviderInfo) => {
      const signIn = running(provider.id);
      batch(() => {
        if (signIn !== undefined) set(dropped, (all) => new Map([...all, [provider.id, signIn.startedAt]]));
        set(connect, (now) => cancelled(now, provider.id));
      });
      void models.cancelLogin(provider);
    };
    /** Answers a sign-in's step. Rejects when the answer did not reach it: the field says so, or takes it again. */
    const answer = (signIn: SignIn, value: string) => models.answerSignIn(signIn, value);
    const reportAnswer = (error: unknown) => notify.report(error, MOVED_ON);
    const ConnectDialog = makeConnectDialog(plugin, models.signIns);
    slots.add(Layers, {
      id: CONNECT_DIALOG,
      order: 40,
      component: view("ProvidersConnectLayer", (h) => {
        const open = dialogOpen(dialogs.state(), CONNECT_DIALOG);
        const id = open?.subject as string | undefined;
        const shown = id === undefined ? undefined : connectFor(id);
        if (open === undefined || id === undefined || shown === undefined) return null;
        const close = () => dialogs.close(open.seq);
        const cancel = () => cancelConnect(shown.provider);
        // Keyed by its opening, so a new step in the same sign-in does not draw the dialog anew.
        return ConnectDialog(h, {
          key: `connect-${open.seq}`,
          props: {
            provider: shown.provider,
            method: shown.method,
            signIn: () => running(id),
            answer,
            report: reportAnswer,
            onCancel: cancel,
            // Closing this page's own login cancels it. Another client's runs on, and its notice offers it again.
            elsewhere: !shown.own,
            onClose: shown.own ? cancel : close,
          },
        });
      }),
    });

    /** The sign-ins a notice offers to open (`offered`), with their providers as listed. */
    const offers = memo(() => {
      const open = dialogOpen(dialogs.state(), CONNECT_DIALOG);
      const listed = offered(models.signIns(), {
        dropped: get(dropped),
        setAside: get(setAside),
        shown: open === undefined ? undefined : (open.subject as string),
        hidden: hiddenOwn(get(connect)),
      });
      return listed.flatMap((signIn) => {
        const provider = models.providers().find((candidate) => candidate.id === signIn.provider);
        return provider === undefined ? [] : [{ signIn, provider }];
      });
    });
    /** Puts `signIn` aside here: its notice goes, and it runs on wherever it was started. */
    const putAside = (signIn: SignIn) => set(setAside, (all) => new Map([...all, [signIn.provider, signIn.startedAt]]));
    const SignInNotices = view("ProvidersSignInNotices", (h) =>
      offers().map(({ signIn, provider }) =>
        h.div
          .key(`${provider.id} ${signIn.startedAt}`)
          .class("callout callout-info composer-callout providers-sign-in")
          .attr("role", "status")
          .children(
            KeyIcon(h),
            h.span(`Signing in to ${provider.name} waits for you.`),
            h.button
              .class("button button-primary small")
              .on("click", () => (openConnect(provider.id), undefined))
              .children("Open"),
            // This page's own login is cancelled in its dialog; another client's is set aside here, and runs on.
            shownOwn(get(connect))?.provider.id === provider.id
              ? null
              : h.button
                  .class("icon-button")
                  .attrs({ type: "button", "aria-label": "Dismiss", "data-tip": "Dismiss" })
                  .on("click", () => (putAside(signIn), undefined))
                  .children(XIcon(h)),
          ),
      ),
    );

    /** Opens the logout dialog for `provider`: it closes when the provider is no longer listed or connected. */
    const logout = (provider: ProviderInfo) =>
      dialogs.open(LOGOUT_DIALOG, {
        subject: provider.id,
        holds: () => models.providers().some((candidate) => candidate.id === provider.id && candidate.configured),
      });
    slots.add(Layers, {
      id: LOGOUT_DIALOG,
      order: 40,
      component: view("ProvidersLogoutLayer", (h) => {
        const open = dialogOpen(dialogs.state(), LOGOUT_DIALOG);
        // The provider as it is listed now.
        const provider = open === undefined ? undefined : models.providers().find((candidate) => candidate.id === open.subject && candidate.configured);
        if (open === undefined || provider === undefined) return null;
        return LogoutDialog(h, {
          key: `logout-${open.seq}`,
          props: {
            provider,
            logout: () => void models.logout(provider),
            close: () => dialogs.close(open.seq),
          },
        });
      }),
    });
    const CustomProviderDialog = makeCustomProviderDialog(plugin);
    slots.add(Layers, {
      id: CUSTOM_DIALOG,
      order: 40,
      component: view("ProvidersCustomLayer", (h) => {
        const open = dialogOpen(dialogs.state(), CUSTOM_DIALOG);
        // A call ending after another dialog took its place closes nothing: `close` closes this opening only.
        return open === undefined
          ? null
          : CustomProviderDialog(h, {
              key: `custom-${open.seq}`,
              props: { add: addCustom, onClose: () => dialogs.close(open.seq) },
            });
      }),
    });
    const open = () => {
      setWelcome(!models.configured());
      settings.open(SECTION);
    };

    const setLogo = (provider: ProviderInfo, svg: string | undefined) => models.setLogo(provider, svg);
    const custom: CustomActions = {
      changeLogo: plugin.action("change a logo", async (provider: ProviderInfo) => {
        const picked = await pickSvg();
        if (picked === undefined) return;
        if ("problem" in picked) notify.toast({ level: "error", message: picked.problem });
        else await setLogo(provider, picked.svg).catch((error) => notify.report(error, "Could not save the logo"));
      }),
      removeLogo: (provider) => void setLogo(provider, undefined).catch((error) => notify.report(error, "Could not remove the logo")),
      remove: (provider) => void removeCustom(provider),
    };
    const addCustom = async (draft: CustomProviderDraft, key: string, logo: string | undefined): Promise<boolean> => {
      try {
        const provider = await models.addCustom(customProviderSpec(draft));
        // Its key answers its own sign-in, and goes with it whatever it comes to.
        if (key !== "" && (await login(provider, "api_key", { key })) === undefined)
          notify.toast({ level: "warning", message: `Added ${provider.name} without its key, as another sign-in runs. Connect it once that ends.` });
        if (logo !== undefined) await setLogo(provider, logo);
        return true;
      } catch (error) {
        // Saved, but not listed yet: added all the same, so the form closes, as Add again would make a second one.
        if (error instanceof ProviderPending) {
          const then = [key === "" ? undefined : "connect it with its key", logo === undefined ? undefined : "set its logo"].filter(
            (each) => each !== undefined,
          );
          notify.toast({
            level: "info",
            message: `Saved ${error.providerName}. It shows once the host lists it${then.length === 0 ? "" : `: ${then.join(" and ")} then`}.`,
          });
          return true;
        }
        notify.report(error, `Could not add ${draft.name.trim()}`);
        return false;
      }
    };
    // The host forgets the key it stored for the provider first, and keeps the provider when it cannot: one call, so a
    // key never outlives its provider for a later one of the same name to inherit.
    const removeCustom = (provider: ProviderInfo) =>
      models.removeCustom(provider).catch((error: unknown) => notify.report(error, `Could not remove ${provider.name}`));
    const groups = memo(() => providerGroups(models.providers(), query(), filter()));

    /** A sign-in to it runs on the host, whichever client started it. */
    const busyOf = (provider: ProviderInfo) =>
      models.loggingIn() === provider.id || models.signIns().some((signIn) => signIn.provider === provider.id && signIn.ended === undefined);
    // Its rows are a part: its own is the default, and a plugin replaces it everywhere by adding one of its own.
    const ProviderRow = view<ProviderRowProps>("ProviderRow", (h, props) => {
      const { provider } = props;
      const busy = busyOf(provider);
      /** This client's sign-in to it: its dialog gives focus back to the button it was started from, so that stays (it does nothing meanwhile). */
      const mine = models.loggingIn() === provider.id;
      /** Another sign-in runs: this client's to another provider, or another client's to this one. */
      const blocked = !mine && (models.loggingIn() !== undefined || busy);
      const methods = provider.auth;
      const login = (type: AuthType) => props.login(type);
      /** Signing in first: it needs nothing pasted. */
      const ways = [...methods].sort((a, b) => (a.type === b.type ? 0 : a.type === "oauth" ? -1 : 1));
      /** Its sign-in stopped working: signing in again is what to do. */
      const again = provider.expired !== undefined && methods.some((method) => method.type === "oauth");
      const connectLabel = busy ? Spinner(h) : "Connect";
      return h.div.class("setting-row provider", provider.configured && "configured").children(
        h.span.class("setting-lead").children(
          ProviderLogo(h, {
            id: provider.id,
            name: provider.name,
            custom: provider.logo,
          }),
        ),
        h.span
          .class("setting-text provider-info")
          .children(
            h.span.class("setting-title provider-name").children(provider.name),
            h.span.class("setting-desc provider-desc tw:truncate").children(describeProvider(provider)),
          ),
        h.span
          .class("setting-control")
          // Once its sign-in ends, focus left on nothing (the dialog's button gone, as the row moves to Connected) goes
          // to the row's first button: Connect, or Manage once connected.
          .onMount(
            ref<HTMLSpanElement>((control) =>
              root((dispose) => {
                effect(() => {
                  if (returning() !== provider.id || busyOf(provider)) return;
                  // After the draw this change causes: the dialog gone, and this row's buttons drawn enabled. A
                  // microtask could run first, and find the dialog still focused, or no button enabled yet.
                  afterDraw(() => {
                    // Started a moment ago, it may not be listed as running yet. A row drawn anew takes it instead.
                    if (returning() !== provider.id || busyOf(provider) || !control.isConnected) return;
                    setReturning(undefined);
                    const active = document.activeElement;
                    if (active === null || active instanceof HTMLBodyElement) control.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
                  });
                });
                return dispose;
              }),
            ),
          )
          .children(
            !provider.configured
              ? methods.length > 1 || provider.custom
                ? // Several ways in (or a custom provider's own options): Connect opens a menu, as Manage does.
                  Popover(h, {
                    label: `Connect ${provider.name}`,
                    tip: busy ? "Connecting…" : "Choose how to connect",
                    disabled: blocked,
                    triggerClass: "button small provider-connect",
                    placement: "bottom-end",
                    trigger: connectLabel,
                    children: (h, close) => [
                      // While its sign-in runs (its dialog closed, the host still at it), a way in waits for it to end.
                      ...ways.map((method) =>
                        MenuItem(h, {
                          label: methodLabel(method),
                          close,
                          run: () => !busyOf(provider) && login(method.type),
                        }),
                      ),
                      ...(provider.custom ? customItems(h, { provider, custom, close }) : []),
                    ],
                  })
                : h.button
                    .class("button small provider-connect")
                    .attrs({
                      "aria-label": `Connect ${provider.name}`,
                      "aria-disabled": busy ? "true" : undefined,
                      "data-tip": busy ? "Connecting…" : undefined,
                    })
                    .prop("disabled", blocked)
                    .on("click", () => {
                      if (!busyOf(provider) && methods[0] !== undefined) login(methods[0].type);
                      return undefined;
                    })
                    .children(connectLabel)
              : [
                  busy && !again ? Spinner(h) : null,
                  again
                    ? h.button
                        .class("button small button-primary provider-connect")
                        .attrs({
                          "aria-disabled": busy ? "true" : undefined,
                          "data-tip": busy ? "Connecting…" : provider.expired,
                        })
                        .prop("disabled", blocked)
                        .on("click", () => {
                          if (!busyOf(provider)) login("oauth");
                          return undefined;
                        })
                        .children(busy ? Spinner(h) : "Sign in again")
                    : null,
                  // Nothing to manage while a sign-in runs: its own button (Sign in again) is the one its dialog returns to.
                  Popover(h, {
                    label: `${provider.name} options`,
                    tip: "Options",
                    disabled: blocked || busy,
                    triggerClass: "button small provider-connect",
                    placement: "bottom-end",
                    trigger: "Manage",
                    children: (h, close) => [
                      ...methods.map((method) =>
                        MenuItem(h, {
                          label: method.type === "oauth" ? "Sign in again" : "Replace API key",
                          close,
                          run: () => login(method.type),
                        }),
                      ),
                      ...(!fromEnv(provider.source) && provider.source !== "no key required"
                        ? [
                            h.div.class("menu-sep"),
                            MenuItem(h, {
                              label: "Log out",
                              close,
                              run: () => logout(provider),
                              danger: true,
                            }),
                          ]
                        : []),
                      ...(provider.custom ? customItems(h, { provider, custom, close }) : []),
                    ],
                  }),
                ],
          ),
      );
    });
    slots.add(ProviderRowPart, {
      id: "providers.row",
      phase: "default",
      component: ProviderRow,
    });

    /**
     * Each provider's entry, made once for each snapshot of it: a search that keeps a provider keeps its row, and a
     * provider that changes is a new snapshot, drawn anew (`SettingsGroup.entries`).
     */
    const entries = new WeakMap<ProviderInfo, SettingsEntry>();
    const entryOf = (provider: ProviderInfo): SettingsEntry => {
      let found = entries.get(provider);
      if (found === undefined) {
        found = {
          text: `provider login ${providerText(provider)}`,
          view: view("ProviderEntry", (h) =>
            ProviderRowView(h, {
              provider,
              login: (type) => void login(provider, type),
            }),
          ),
        };
        entries.set(provider, found);
      }
      return found;
    };

    /** Enter starts the first match's quickest way in. */
    const connectFirst = () => {
      const provider = groups()
        .flatMap((group) => group.providers)
        .find((candidate) => !candidate.configured);
      const method = provider?.auth.find((candidate) => candidate.type === "oauth") ?? provider?.auth[0];
      if (provider !== undefined && method !== undefined && models.loggingIn() === undefined) void login(provider, method.type);
    };
    const Search = view("ProvidersSearch", (h) =>
      h.div.class("providers-top").children(
        welcome() ? h.p.class("settings-intro").children("Connect a provider to start chatting: sign in with a subscription, or paste an API key.") : null,
        SignInNotices(h, { props: {} }),
        SearchField(h, {
          ref: (input) => queueMicrotask(() => input.focus()),
          value: query(),
          onInput: setQuery,
          placeholder: `Search ${models.providers().length} providers`,
          label: "Search providers",
          onKeyDown: (event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            connectFirst();
          },
          // Which ways in to list.
          children: Popover(h, {
            label: filter() === "all" ? "Filter providers" : `Showing: ${FILTERS.find((option) => option.value === filter())!.label}`,
            trigger: FilterIcon(h),
            triggerClass: filter() === "all" ? "icon-button" : "icon-button active",
            placement: "bottom-end",
            children: (h, close) =>
              FILTERS.map((option) =>
                MenuItem(h, {
                  label: option.label,
                  checked: filter() === option.value,
                  close,
                  run: () => setFilter(option.value),
                }),
              ),
          }),
        }),
      ),
    );

    slots.add(SettingsSections, {
      id: SECTION,
      order: 20,
      title: "Providers",
      icon: iconView("key"),
      intro: Search,
      empty: view("ProvidersEmpty", (h) =>
        !models.providersLoaded()
          ? h.p.class("settings-empty").children(Spinner(h), " Loading providers…")
          : query().trim() !== "" || filter() !== "all"
            ? h.p.class("settings-empty").children(`No providers match${query().trim() === "" ? "" : ` “${query().trim()}”`}`)
            : h.p.class("settings-empty").children("No provider plugins are loaded. Check Plugins."),
      ),
    });
    for (const [order, title] of GROUPS.entries()) {
      slots.add(SettingsGroups, {
        id: `${SECTION}.${order}`,
        order,
        section: SECTION,
        // A search's matches need no heading.
        ...(title === "Results" ? {} : { title }),
        entries: () => (groups().find((group) => group.title === title)?.providers ?? []).map(entryOf),
      });
    }
    // Last: adding a custom provider, while browsing (it answers no search).
    const customEntry: SettingsEntry = {
      text: "provider add custom openai compatible ollama gateway",
      view: view("CustomProviderEntry", (h) => customProviderRow(h, () => dialogs.open(CUSTOM_DIALOG))),
    };
    slots.add(SettingsGroups, {
      id: `${SECTION}.custom`,
      order: GROUPS.length,
      section: SECTION,
      // Titled, so it is not merged into the untitled search results.
      title: "Custom",
      entries: () => (models.providersLoaded() && query().trim() === "" && filter() !== "oauth" ? [customEntry] : []),
    });
    slots.add(ComposerNotices, {
      id: SECTION,
      order: 10,
      component: view("ProvidersNotice", (h) =>
        models.providersLoaded() && !models.configured()
          ? h.div.class("callout callout-info composer-callout").children(
              KeyIcon(h),
              h.span("No model provider connected."),
              h.button
                .class("button button-primary small")
                .on("click", () => (open(), undefined))
                .children("Connect"),
            )
          : null,
      ),
    });
    // A sign-in waiting on the person that no dialog shows, where they chat.
    slots.add(ComposerNotices, {
      id: `${SECTION}.sign-ins`,
      order: 5,
      component: SignInNotices,
    });
    // A request a provider refused for want of a working sign-in or key: connecting it again is what fixes it.
    const connectAgain = plugin.action("connect", (provider: ProviderInfo, type: AuthType) => login(provider, type));
    slots.add(ErrorActions, {
      id: SECTION,
      order: 10,
      component: provide(
        errorAction({ providers: models.providers, loggingIn: models.loggingIn }),
        perform(ConnectProvider, ({ provider, type }) => {
          const found = models.providers().find((candidate) => candidate.id === provider);
          if (found !== undefined) connectAgain(found, type as AuthType);
        }),
      ),
    });
    slots.add(Actions, {
      id: LlmActionIds.providers,
      order: 5,
      title: "Log in to a provider…",
      category: "Providers",
      keywords: ["sign in", "api key", "credentials"],
      icon: iconView("key"),
      run: open,
    });
  },
});
