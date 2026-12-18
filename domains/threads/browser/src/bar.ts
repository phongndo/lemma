/**
 * A tab's address bar: showing its page's address, or being typed in over the address `over`. The page going
 * elsewhere (Back, Forward, a link) drops what was typed, as sending it or Escape does.
 */
export type Bar = { readonly _tag: "Showing" } | { readonly _tag: "Editing"; readonly draft: string; readonly over: string | undefined };

export type BarEvent =
  | { readonly _tag: "Typed"; readonly draft: string; readonly url: string | undefined }
  | { readonly _tag: "UrlChanged"; readonly url: string | undefined }
  | { readonly _tag: "Sent" }
  | { readonly _tag: "Cancelled" };

export const SHOWING: Bar = { _tag: "Showing" };

/** The bar after `event`: typed over one address, it shows what was typed until the page is at another. */
export const barAfter = (bar: Bar, event: BarEvent): Bar => {
  switch (event._tag) {
    case "Typed":
      return { _tag: "Editing", draft: event.draft, over: event.url };
    case "UrlChanged":
      return bar._tag === "Editing" && bar.over !== event.url ? SHOWING : bar;
    case "Sent":
    case "Cancelled":
      return SHOWING;
  }
};

/** What the bar shows over the page at `url`: what was typed over it, else its address. */
export const barText = (bar: Bar, url: string | undefined): string => (bar._tag === "Editing" && bar.over === url ? bar.draft : (url ?? ""));
