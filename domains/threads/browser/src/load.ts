/** What a page failed to load. */
export interface Failure {
  readonly url: string;
  readonly description: string;
}

/**
 * Where a page is in loading what it shows: nothing yet, loading, shown, failed (and why), or its process gone. A
 * failure or a crash ends a load: what shows it (Stop, the progress bar) goes as the note saying so comes.
 */
export type Load =
  | { readonly _tag: "Blank" }
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Shown" }
  | { readonly _tag: "Failed"; readonly failure: Failure }
  | { readonly _tag: "Crashed"; readonly url: string };

export type LoadEvent =
  /** A load begins: asked for (an address, Reload), or the page's own (a link). */
  | { readonly _tag: "Started" }
  /** The page stopped loading, as it does after a load ends however it ended. */
  | { readonly _tag: "Stopped" }
  | { readonly _tag: "Failed"; readonly failure: Failure }
  | { readonly _tag: "Crashed"; readonly url: string };

export const BLANK: Load = { _tag: "Blank" };
export const LOADING: Load = { _tag: "Loading" };

/** The load after `event`: stopping shows what was loading, and leaves a failure or a crash saying so. */
export const loadAfter = (load: Load, event: LoadEvent): Load => {
  switch (event._tag) {
    case "Started":
      return LOADING;
    case "Stopped":
      return load._tag === "Loading" ? { _tag: "Shown" } : load;
    case "Failed":
      return { _tag: "Failed", failure: event.failure };
    case "Crashed":
      return { _tag: "Crashed", url: event.url };
  }
};

export const isLoading = (load: Load): boolean => load._tag === "Loading";

/** What the page says instead of showing: why it failed, or that it crashed. */
export const failureOf = (load: Load): Failure | undefined =>
  load._tag === "Failed" ? load.failure : load._tag === "Crashed" ? { url: load.url, description: "The page crashed." } : undefined;
