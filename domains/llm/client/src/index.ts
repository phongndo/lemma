import { HostError } from "@lemma/contracts";
import { LlmChannels, ThinkingLevel } from "@lemma/llm";
import type { AuthType, CustomProviderSpec, ModelInfo, ProviderInfo, SignIn } from "@lemma/llm";
import { load, loadJson, loadStrings, recordOf, save } from "@lemma/web/storage";
import { browserPlace } from "@lemma/credentials/web";
import { clampThinking, DEFAULT_THINKING, LLM_CONTRACT, Models, ProviderPending, resolveModel, signInReturn } from "@lemma/llm/web";
import { Client, Notify, currentOwner, defineWebPlugin, get, memo, set, signal, stateOf, untrack } from "@lemma/web";
import { listingAnswered, unlisted } from "./listing.ts";
import type { Listing } from "./listing.ts";

const NONE: readonly never[] = [];
const MODEL_KEY = "lemma.model";
const THINKING_KEY = "lemma.thinkingByModel";
const FAVORITES_KEY = "lemma.favoriteModels";
/** How long a change to a provider waits for the host to list it changed (ms). */
const SETTLE_MS = 5_000;

/**
 * Providers and models as the host reports them, and this browser's choices:
 * the preferred model, a reasoning level per model, and favorites.
 */
export default defineWebPlugin({
  id: "llm.client",
  implements: [LLM_CONTRACT],
  requires: { client: Client, notify: Notify },
  provides: { models: Models },
  setup: ({ client, notify }, plugin) => {
    // The plugin's own: they end when it stops.
    const owner = currentOwner()!;
    const listing = stateOf<Listing>(owner, unlisted);
    const providers = memo((): readonly ProviderInfo[] => {
      const now = get(listing);
      return now._tag === "Listed" ? now.providers : NONE;
    });
    const models = memo((): readonly ModelInfo[] => {
      const now = get(listing);
      return now._tag === "Listed" ? now.models : NONE;
    });
    const loadedAt = memo(() => get(listing)._tag === "Listed");
    const [preferred, setPreferred] = signal(load(MODEL_KEY));
    const [thinkingByModel, setThinkingByModel] = signal<Readonly<Record<string, ThinkingLevel>>>(
      loadJson(
        THINKING_KEY,
        {},
        recordOf((value): value is ThinkingLevel => (ThinkingLevel.literals as readonly unknown[]).includes(value)),
      ),
    );
    const [favorites, setFavorites] = signal<readonly string[]>(loadStrings(FAVORITES_KEY));
    const [loggingIn, setLoggingIn] = signal<string>();
    const [signIns, setSignIns] = signal<readonly SignIn[]>([]);
    // Each list is all of them: one heard on reconnecting replaces what was left from before.
    plugin.onCleanup(client.follow(LlmChannels.signIns, undefined, (list) => setSignIns(list)));

    const selected = memo(() => resolveModel(models(), preferred()));
    const thinking = memo(() => {
      const model = selected();
      return model === undefined ? undefined : clampThinking(model, thinkingByModel()[model.ref] ?? DEFAULT_THINKING);
    });
    const configured = memo(() => providers().some((provider) => provider.configured));

    /** Each listing applied calls these, so `settle` hears it. */
    const listings = new Set<() => void>();
    /** Numbers the listings asked for: the newest one answered shows, and an older one answering after it is dropped. */
    let asked = 0;
    /** The listing asked for last: one that fails before it answers waits for it, so whoever awaits a listing sees one. */
    let latest: Promise<void> = Promise.resolve();
    const refresh = (): Promise<void> => {
      const seq = ++asked;
      const listed = (async () => {
        try {
          const [nextProviders, nextModels] = await Promise.all([
            client.channel.call(LlmChannels.providers, undefined),
            client.channel.call(LlmChannels.models, { available: true }),
          ]);
          const before = untrack(() => get(listing));
          const after = listingAnswered(before, seq, nextProviders, nextModels);
          if (after === before) return;
          set(listing, after);
          for (const heard of listings) heard();
        } catch (error) {
          // Asked again meanwhile (`llm.changes` reporting the login this listing follows, say): the later one answers.
          if (seq !== asked) return latest;
          throw error;
        }
      })();
      latest = listed;
      return listed;
    };

    // Listed when subscribed, and again after each change it reports: a login wherever it ran, a provider's catalog
    // refreshing (a ChatGPT plan's list, say). It starts afresh, so lists again, when the llm plugin reloads (a change
    // to its providers) or comes back.
    plugin.onCleanup(client.follow(LlmChannels.changes, undefined, () => void refresh().catch((error) => notify.report(error, "Sync failed"))));

    /**
     * Waits until the host lists a provider as `listed` wants, after a change
     * saved to the llm plugin's config: its reload may finish after the reply,
     * and `llm.changes` says when, starting afresh on the reloaded plugin.
     * Undefined if it is not listed so within `SETTLE_MS`, or the plugin stops first: the wait is the plugin's, on its
     * own timer.
     */
    const waits = new Set<() => void>();
    let stopped = false;
    plugin.onCleanup(() => {
      stopped = true;
      // Each removes itself, which a Set's iteration allows.
      for (const end of waits) end();
    });
    const settle = (id: string, listed: (provider: ProviderInfo | undefined) => boolean) =>
      new Promise<ProviderInfo | undefined>((resolve) => {
        let cancel = () => {};
        const finish = (found: ProviderInfo | undefined) => {
          if (!waits.delete(end)) return;
          listings.delete(check);
          cancel();
          resolve(found);
        };
        const end = () => finish(undefined);
        const check = () => {
          const found = providers().find((provider) => provider.id === id);
          if (listed(found)) finish(found);
        };
        if (stopped) return resolve(undefined);
        waits.add(end);
        listings.add(check);
        cancel = plugin.after(SETTLE_MS, end);
        check();
      });
    return {
      models: {
        providers,
        providersLoaded: loadedAt,
        models,
        modelsLoaded: loadedAt,
        configured,
        preferred,
        selected,
        thinking,
        choose: (ref: string | undefined) => {
          save(MODEL_KEY, ref);
          setPreferred(ref);
        },
        chooseThinking: (level: ThinkingLevel) => {
          const model = selected();
          if (model === undefined) return;
          const next = { ...thinkingByModel(), [model.ref]: level };
          setThinkingByModel(next);
          save(THINKING_KEY, JSON.stringify(next));
        },
        favorites,
        toggleFavorite: (ref: string) => {
          const next = favorites().includes(ref) ? favorites().filter((item) => item !== ref) : [...favorites(), ref];
          setFavorites(next);
          save(FAVORITES_KEY, JSON.stringify(next));
        },
        turnOptions: () => {
          const model = selected();
          if (model === undefined) return undefined;
          const level = thinking();
          return { model: model.ref, ...(level === undefined ? {} : { thinking: level }) };
        },
        loggingIn,
        login: async (provider: ProviderInfo, type: AuthType) => {
          if (loggingIn() !== undefined) return false;
          setLoggingIn(provider.id);
          try {
            // Where this page's browser is may decide a sign-in's way in; the desktop app's page offers a way back to it.
            const returnTo = signInReturn((window as Window & { lemmaDesktop?: { readonly deepLinkScheme?: string } }).lemmaDesktop);
            await client.channel.call(LlmChannels.login, {
              provider: provider.id,
              type,
              browser: browserPlace(location.hostname),
              ...(returnTo === undefined ? {} : { returnTo }),
            });
            // Listed now, so it shows connected as the call returns: `llm.changes` reports it too, a moment later.
            await refresh();
            return true;
          } catch (error) {
            // Whoever cancelled it knows.
            if (!(error instanceof HostError && error.code === "Cancelled")) notify.report(error, `Login to ${provider.name} failed`);
            return false;
          } finally {
            setLoggingIn(undefined);
          }
        },
        signIns,
        answerSignIn: (signIn: SignIn, value: string) => client.channel.call(LlmChannels.answerSignIn, { provider: signIn.provider, seq: signIn.seq, value }),
        cancelLogin: async (provider: ProviderInfo) => {
          return client.channel.call(LlmChannels.cancelLogin, { provider: provider.id }).catch((error) => {
            notify.report(error, `Could not cancel the ${provider.name} login`);
            // It may still run: say so, so the caller does not forget it.
            return true;
          });
        },
        logout: async (provider: ProviderInfo) => {
          try {
            await client.channel.call(LlmChannels.logout, { provider: provider.id });
            notify.toast({ level: "info", message: `Logged out of ${provider.name}. To end its access there too, revoke it with ${provider.name}.` });
            await refresh();
          } catch (error) {
            notify.report(error, "Logout failed");
          }
        },
        addCustom: async (spec: CustomProviderSpec) => {
          const id = await client.channel.call(LlmChannels.addCustom, { spec });
          const provider = await settle(id, (found) => found !== undefined);
          // Saved all the same: it shows once the host lists it, and adding it again would add a second one.
          if (provider === undefined) throw new ProviderPending(id, spec.name);
          return provider;
        },
        removeCustom: async (provider: ProviderInfo) => {
          await client.channel.call(LlmChannels.removeCustom, { provider: provider.id });
          await settle(provider.id, (found) => found === undefined);
        },
        setLogo: async (provider: ProviderInfo, svg: string | undefined) => {
          await client.channel.call(LlmChannels.setLogo, svg === undefined ? { provider: provider.id } : { provider: provider.id, svg });
          await settle(provider.id, (found) => found?.logo === svg);
        },
        refresh,
      },
    };
  },
});
