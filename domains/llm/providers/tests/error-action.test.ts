// @vitest-environment happy-dom
import { Component } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Effect } from "effect";
import { describe, expect, test } from "vitest";
import type { ProviderInfo } from "@lemma/llm";
import { ConnectProvider, errorAction } from "../src/error-action.ts";

const provider = (over: Partial<ProviderInfo>): ProviderInfo => ({
  id: "openai",
  name: "OpenAI",
  configured: false,
  auth: [
    { type: "api_key", name: "API key", interactive: true },
    { type: "oauth", name: "ChatGPT", interactive: true, subscription: true },
  ],
  ...over,
});

const scene = (providers: readonly ProviderInfo[], loggingIn?: string) =>
  HtmlScene.make(errorAction({ providers: () => providers, loggingIn: () => loggingIn }) as never, { provider: "openai" } as never);

describe("a refused request's error action", () => {
  test("connects the provider with its sign-in, preferred to a key", () =>
    Effect.gen(function* () {
      const s = yield* scene([provider({})]);
      s.click(HtmlLocator.role("button", { name: "Connect OpenAI" }))
        .expectExact(ConnectProvider.make({ provider: "openai", type: "oauth" }) as never)
        .resolve(ConnectProvider as never, Component.noop as never);
    }).pipe(Effect.scoped, Effect.runPromise));

  test("asks to sign in again when the sign-in expired", () =>
    Effect.gen(function* () {
      const s = yield* scene([provider({ configured: true, expired: "refresh token revoked" })]);
      s.click(HtmlLocator.role("button", { name: "Sign in to OpenAI again" }))
        .expectExact(ConnectProvider.make({ provider: "openai", type: "oauth" }) as never)
        .resolve(ConnectProvider as never, Component.noop as never);
    }).pipe(Effect.scoped, Effect.runPromise));

  test("draws nothing for a provider that works, or one with no interactive login", () =>
    Effect.gen(function* () {
      for (const providers of [[provider({ configured: true })], [provider({ auth: [{ type: "api_key", name: "Key", interactive: false }] })], []]) {
        const s = yield* scene(providers);
        expect(() => s.click(HtmlLocator.role("button"))).toThrow();
      }
    }).pipe(Effect.scoped, Effect.runPromise));
});
