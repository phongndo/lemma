import type { ProfileInfo } from "@lemma/profiles";

/*
 * The web half's state with cases, and the moves between them: what runs for each profile, the listing shown, and
 * which of its dialogs is open. Pure, so tests check each move without a page.
 */

export const NEW_DIALOG = "profiles.new";
export const DELETE_DIALOG = "profiles.delete";

/** What runs for one profile: nothing, opening it (a window or a tab), or stopping its host. Each holds its call's `seq`. */
export type ProfileOp = { readonly _tag: "Idle" } | { readonly _tag: "Opening"; readonly seq: number } | { readonly _tag: "Stopping"; readonly seq: number };

/** What runs, by profile name. A profile it has no entry for is Idle, so an op that ends leaves nothing behind. */
export type ProfileOps = ReadonlyMap<string, Exclude<ProfileOp, { readonly _tag: "Idle" }>>;

const IDLE: ProfileOp = { _tag: "Idle" };

export const opOf = (ops: ProfileOps, name: string): ProfileOp => ops.get(name) ?? IDLE;

/** Starts `op` on `name` while it is Idle. Otherwise it gives `ops` back unchanged, and the caller does nothing. */
export const beginOp = (ops: ProfileOps, name: string, op: Exclude<ProfileOp, { readonly _tag: "Idle" }>): ProfileOps =>
  ops.has(name) ? ops : new Map([...ops, [name, op]]);

/** Ends the op on `name` that holds `seq`. A result for a call no longer running changes nothing. */
export const endOp = (ops: ProfileOps, name: string, seq: number): ProfileOps => {
  if (ops.get(name)?.seq !== seq) return ops;
  const next = new Map(ops);
  next.delete(name);
  return next;
};

/** The profiles shown, and the listing asked for last while it runs: only that listing's answer is shown. */
export type Listing =
  | { readonly _tag: "Listed"; readonly profiles: readonly ProfileInfo[] }
  | { readonly _tag: "Listing"; readonly seq: number; readonly profiles: readonly ProfileInfo[] };

export const unlisted: Listing = { _tag: "Listed", profiles: [] };

/** Asks for a listing numbered `seq`: the profiles shown stay until it answers. */
export const listingAsked = (listing: Listing, seq: number): Listing => ({ _tag: "Listing", seq, profiles: listing.profiles });

/** Shows the answer to listing `seq` while it is the one asked for last. An earlier listing that answers late is dropped. */
export const listingAnswered = (listing: Listing, seq: number, profiles: readonly ProfileInfo[]): Listing =>
  listing._tag === "Listing" && listing.seq === seq ? { _tag: "Listed", profiles } : listing;

/**
 * Ends listing `seq`, which failed, while it is the one asked for last: the profiles shown stay. It gives `listing`
 * back unchanged for an earlier listing, so the caller can leave its failure unreported.
 */
export const listingFailed = (listing: Listing, seq: number): Listing =>
  listing._tag === "Listing" && listing.seq === seq ? { _tag: "Listed", profiles: listing.profiles } : listing;

/** Which dialog of the web half's is open, with the profile it asks about. */
export type ProfilesDialog = { readonly _tag: "Closed" } | { readonly _tag: "New" } | { readonly _tag: "Delete"; readonly name: string };

export const closed: ProfilesDialog = { _tag: "Closed" };

/** The id `dialog` is open as in `Dialogs`. */
export const dialogId = (dialog: ProfilesDialog): string | undefined => {
  switch (dialog._tag) {
    case "Closed":
      return undefined;
    case "New":
      return NEW_DIALOG;
    case "Delete":
      return DELETE_DIALOG;
  }
};

/**
 * What stays open of `dialog`, given the dialog the page shows (`shown`) and the profiles listed. It closes when the
 * page shows another dialog or none, and the delete dialog closes when its profile is no longer listed.
 */
export const reconcileDialog = (dialog: ProfilesDialog, shown: string | undefined, profiles: readonly ProfileInfo[]): ProfilesDialog => {
  switch (dialog._tag) {
    case "Closed":
      return dialog;
    case "New":
      return shown === NEW_DIALOG ? dialog : closed;
    case "Delete":
      return shown === DELETE_DIALOG && profiles.some((profile) => profile.name === dialog.name) ? dialog : closed;
  }
};
