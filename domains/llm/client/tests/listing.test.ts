import { describe, expect, it } from "vitest";
import type { ModelInfo, ProviderInfo } from "@lemma/llm";
import { listingAnswered, unlisted } from "../src/listing.ts";

const provider = (id: string): ProviderInfo => ({ id, name: id, configured: true, auth: [] });
const model = (ref: string) => ({ ref }) as unknown as ModelInfo;

describe("the providers and models shown", () => {
  it("shows the first listing to answer, then each newer one", () => {
    const first = listingAnswered(unlisted, 2, [provider("openai")], [model("openai/gpt")]);
    expect(first).toEqual({ _tag: "Listed", seq: 2, providers: [provider("openai")], models: [model("openai/gpt")] });
    const newer = listingAnswered(first, 3, [provider("anthropic")], []);
    expect(newer).toEqual({ _tag: "Listed", seq: 3, providers: [provider("anthropic")], models: [] });
  });

  it("drops a listing asked before the one shown", () => {
    const shown = listingAnswered(unlisted, 3, [provider("anthropic")], []);
    expect(listingAnswered(shown, 2, [provider("openai")], [])).toBe(shown);
    expect(listingAnswered(shown, 3, [], [])).toBe(shown);
  });
});
