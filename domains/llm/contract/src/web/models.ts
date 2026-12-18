import type { AuthType, CustomProviderSpec, ModelInfo, ModelRef, ProviderInfo, SignIn, ThinkingLevel } from "../llm.ts";
import { Context } from "effect";
import type { Accessor } from "@lemma/web";

export interface ModelsService {
  readonly providers: Accessor<readonly ProviderInfo[]>;
  readonly providersLoaded: Accessor<boolean>;
  /** Models usable now. */
  readonly models: Accessor<readonly ModelInfo[]>;
  readonly modelsLoaded: Accessor<boolean>;
  /** Some provider is set up. */
  readonly configured: Accessor<boolean>;
  /** The remembered choice, which may name a model that is not available. */
  readonly preferred: Accessor<string | undefined>;
  readonly selected: Accessor<ModelInfo | undefined>;
  readonly thinking: Accessor<ThinkingLevel | undefined>;
  readonly choose: (ref: string | undefined) => void;
  /** Remembered for the selected model only. */
  readonly chooseThinking: (level: ThinkingLevel) => void;
  readonly favorites: Accessor<readonly string[]>;
  readonly toggleFavorite: (ref: string) => void;
  /** What the next turn should use: the agent's `TurnOptions`. */
  readonly turnOptions: () => ModelChoice | undefined;
  /** The provider whose login this client started and is running. */
  readonly loggingIn: Accessor<string | undefined>;
  /**
   * Starts a login, saying where this page's browser is and where its sign-in page should offer to come back to.
   * Resolves true once the provider is connected; a cancelled login resolves false without a message.
   */
  readonly login: (provider: ProviderInfo, type: AuthType) => Promise<boolean>;
  /** The sign-ins running on the host, whichever client started them, as `llm.sign-ins` lists them. */
  readonly signIns: Accessor<readonly SignIn[]>;
  /** Answers a sign-in's open step. Rejects when it is not open any more (answered elsewhere, or gone by). */
  readonly answerSignIn: (signIn: SignIn, value: string) => Promise<void>;
  /** Stops the provider's running login, from this client or another; false when none was running. */
  readonly cancelLogin: (provider: ProviderInfo) => Promise<boolean>;
  readonly logout: (provider: ProviderInfo) => Promise<void>;
  /**
   * Adds a provider of the user's; resolves with it once the host lists it. Rejects when the host refuses. Rejects with
   * `ProviderPending` when the host saved it but has not listed it within a few seconds: it is saved, and adding it
   * again would add a second one.
   */
  readonly addCustom: (spec: CustomProviderSpec) => Promise<ProviderInfo>;
  /**
   * Removes a provider `addCustom` added, with its logo and the key the host stored for it; resolves once the host no
   * longer lists it. Rejects, keeping the provider, when the host could not forget its key.
   */
  readonly removeCustom: (provider: ProviderInfo) => Promise<void>;
  /** Sets or clears a custom provider's logo (SVG the caller has checked); resolves once the host lists it. */
  readonly setLogo: (provider: ProviderInfo, svg: string | undefined) => Promise<void>;
  readonly refresh: () => Promise<void>;
}

export class Models extends Context.Service<Models, ModelsService>()("lemma-web/Models") {}

/**
 * Why `addCustom` rejected for a provider the host saved but has not listed yet. It is saved under `id`, and shows once
 * the host lists it. Tell it apart with `instanceof`.
 */
export class ProviderPending extends Error {
  readonly _tag = "ProviderPending";
  /** The id the host saved it under. */
  readonly id: string;
  /** Its name, as the person typed it. */
  readonly providerName: string;
  constructor(id: string, providerName: string) {
    super(`Saved ${providerName}, but the host has not listed it yet`);
    this.name = "ProviderPending";
    this.id = id;
    this.providerName = providerName;
  }
}

/** Actions other plugins run by id (`slots.get(Actions, id)?.run()`), so a replacement keeps the id and what calls it keeps working. */
export const LlmActionIds = { providers: "providers.open" } as const;

/** A model and a thinking level, as a turn names them (`TurnOptions` in `@lemma/agent`). */
export interface ModelChoice {
  readonly model?: ModelRef | undefined;
  readonly thinking?: ThinkingLevel | undefined;
}
