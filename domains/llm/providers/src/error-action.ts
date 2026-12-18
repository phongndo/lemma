import { Schema } from "effect";
import type { ProviderInfo } from "@lemma/llm";
import type { ErrorActionProps } from "@lemma/threads";
import { action, run, view } from "@lemma/web";
import type { Accessor } from "@lemma/web";

/** Connects a provider again by its id, with one of its login methods: the providers plugin performs it. */
export const ConnectProvider = action("llm/ConnectProvider", { args: { provider: Schema.String, type: Schema.String } });

/**
 * A request a provider refused for want of a working sign-in or key: a button that connects it again, which is what
 * fixes it. Nothing while a sign-in runs is it enabled, and a provider that works, or offers no interactive login,
 * draws nothing.
 */
export const errorAction = (deps: { readonly providers: Accessor<readonly ProviderInfo[]>; readonly loggingIn: Accessor<string | undefined> }) =>
  view<ErrorActionProps>("ProvidersErrorAction", (h, props) => {
    const provider = deps.providers().find((candidate) => candidate.id === props.provider);
    if (provider === undefined || (provider.configured && provider.expired === undefined)) return null;
    const method =
      provider.auth.find((candidate) => candidate.type === "oauth" && candidate.interactive) ?? provider.auth.find((candidate) => candidate.interactive);
    if (method === undefined) return null;
    return h.button
      .class("button small button-primary")
      .prop("disabled", deps.loggingIn() !== undefined)
      .on("click", run(ConnectProvider.make({ provider: provider.id, type: method.type })))
      .children(provider.expired !== undefined ? `Sign in to ${provider.name} again` : `Connect ${provider.name}`);
  });
