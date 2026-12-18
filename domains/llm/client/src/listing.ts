import type { ModelInfo, ProviderInfo } from "@lemma/llm";

/**
 * The providers and models shown: none before the first listing answers, then the newest listing answered, by the
 * `seq` it was asked with. Listings answer out of order. One that fails changes nothing, so a good listing stays.
 */
export type Listing =
  | { readonly _tag: "Unlisted" }
  | { readonly _tag: "Listed"; readonly seq: number; readonly providers: readonly ProviderInfo[]; readonly models: readonly ModelInfo[] };

export const unlisted: Listing = { _tag: "Unlisted" };

/** Shows the answer to listing `seq`, unless a listing asked after it shows already: then `listing` comes back unchanged. */
export const listingAnswered = (listing: Listing, seq: number, providers: readonly ProviderInfo[], models: readonly ModelInfo[]): Listing => {
  switch (listing._tag) {
    case "Unlisted":
      return { _tag: "Listed", seq, providers, models };
    case "Listed":
      return listing.seq >= seq ? listing : { _tag: "Listed", seq, providers, models };
  }
};
