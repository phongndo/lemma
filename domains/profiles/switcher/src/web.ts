import { MAX_TITLE_LENGTH, ProfileChannels, profileNameFor, profilePage, profileTitle, titleProblem } from "@lemma/profiles";
import type { AvatarChange, ProfileAvatar, ProfileInfo } from "@lemma/profiles";
import { Dialogs, Layers } from "@lemma/frame";
import { SettingsGroups, SettingsMenu, SettingsRoute, SettingsSections } from "@lemma/settings";
import { Dialog, filled, iconView, identicon, MenuItem, PlusIcon, Popover } from "@lemma/look";
import { copyAndTell } from "@lemma/web/clipboard";
import {
  batch,
  Client,
  currentOwner,
  defineWebPlugin,
  effect,
  get,
  latest,
  local,
  memo,
  Notify,
  owned,
  ref,
  Router,
  set,
  Slots,
  stateOf,
  untrack,
  view,
} from "@lemma/web";
import type { Content, LiveH } from "@lemma/web";
import { errorMessage, HostError } from "@lemma/contracts";
import {
  beginOp,
  closed,
  DELETE_DIALOG,
  dialogId,
  endOp,
  listingAnswered,
  listingAsked,
  listingFailed,
  NEW_DIALOG,
  opOf,
  reconcileDialog,
  unlisted,
} from "./ops.ts";
import type { Listing, ProfileOp, ProfileOps, ProfilesDialog } from "./ops.ts";
import styles from "./web.css?inline";

const SECTION = "profiles";

/**
 * The desktop app's bridge (`window.lemmaDesktop`, `apps/desktop/src/preload.cjs`), in its window: a profile opens in a
 * window of its own, and one deleted takes its windows and what its pages kept with it.
 */
const desktop = (
  window as Window & {
    lemmaDesktop?: { readonly openProfile?: (name: string) => Promise<void>; readonly profileRemoved?: (name: string) => Promise<void> };
  }
).lemmaDesktop;

/** How big a picture a profile keeps: a square this many pixels a side, which every place it shows draws smaller. */
const PICTURE_SIZE = 128;

/** What a profile is called when it was given no name: Core for the default, else its name in words. */
const ownTitle = (profile: ProfileInfo) => profileTitle({ name: profile.name, default: profile.default });

/** A seed no profile is likely to have had: for a pattern of its own. */
const randomSeed = (): string => Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** Rows and columns of a pattern. */
const CELLS = [0, 1, 2, 3, 4];

/**
 * A pattern: the seed's identicon (`identicon` in `@lemma/look`), as GitHub draws an account with no picture, its cells
 * in the seed's hue (`--profile-hue`), inset so a circle holds it whole. Drawn apart from the `avatar` part's tile, which
 * a circle would cut.
 */
const PatternImage = (h: LiveH, seed: string): Content => {
  const picture = identicon(seed);
  return h.svg
    .class("profiles-pattern")
    .attrs({ viewBox: "-1.25 -1.25 7.5 7.5", "shape-rendering": "crispEdges", "aria-hidden": "true" })
    .style({ "--profile-hue": String(picture.hue) })
    .children(
      CELLS.flatMap((row) =>
        CELLS.filter((column) => filled(picture, row, column)).map((column) =>
          h.rect.key(`${row}.${column}`).attrs({ x: String(column), y: String(row), width: "1", height: "1", fill: "currentColor" }),
        ),
      ),
    );
};

/** A profile's avatar, as a browser shows one: its own picture, else its pattern, in a circle. */
const Avatar = (h: LiveH, avatar: ProfileAvatar, large = false): Content =>
  h.span
    .class("profiles-avatar", large && "profiles-avatar-large")
    .attr("aria-hidden", "true")
    .children(
      avatar.kind === "picture" && avatar.url
        ? h.img.attrs({ src: avatar.url, alt: "", draggable: "false" })
        : PatternImage(h, avatar.kind === "pattern" ? avatar.seed : ""),
    );

/** A picture file as a profile keeps it: its middle square, `PICTURE_SIZE` a side, as a WebP (else PNG) `data:` URL. */
const shrink = async (file: File): Promise<string> => {
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = PICTURE_SIZE;
    canvas.height = PICTURE_SIZE;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("This browser cannot draw the picture");
    const side = Math.min(image.width, image.height);
    context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, PICTURE_SIZE, PICTURE_SIZE);
    const webp = canvas.toDataURL("image/webp", 0.9);
    return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/png");
  } finally {
    image.close();
  }
};

/**
 * Whether `error` says the host serves no channel `id`, as when its plugin is off there. The transport says so with
 * `NotFound` naming the channel. A domain's own `NotFound` names the channel too when it names nothing else, so the
 * message tells them apart, as the CLI's `refined` does.
 */
const notServed = (error: unknown, id: string): boolean =>
  error instanceof HostError && error.code === "NotFound" && error.subject === id && error.message === `No channel "${id}"`;

/**
 * Switches between the profiles on the host's machine, each a separate Lemma, and manages them. With one profile there
 * is nothing to switch, and the settings button stays a gear. With more, the settings button shows the one this page
 * is as its avatar, as a browser shows its profile, and its menu (`SettingsMenu`) opens another above Settings: in a
 * window of its own in the desktop app, else a tab at that profile's address, its host started when none runs.
 * Settings › Profiles lists them, a row each: its picture, its name, opening it, and its menu (renaming it, stopping
 * its host, copying how to reach it, deleting it); and makes another. A profile's avatar is a pattern its name makes
 * (`PatternImage`), until another pattern or a picture of its own is chosen.
 */
export default defineWebPlugin({
  id: "profiles.switcher",
  styles,
  requires: { client: Client, slots: Slots, router: Router, notify: Notify, dialogs: Dialogs },
  setup: ({ client, slots, router, notify, dialogs }, plugin) => {
    // The plugin's own: they end when it stops.
    const owner = currentOwner()!;
    const listing = stateOf<Listing>(owner, unlisted);
    /** Numbers the listings asked for, and the profiles' ops. */
    let seq = 0;
    /** Lists them again: when the page connects, the menu opens, the section shows, and after one was changed. */
    const refresh = plugin.action("list profiles", async () => {
      const asked = ++seq;
      set(listing, (now) => listingAsked(now, asked));
      let listed: readonly ProfileInfo[];
      try {
        listed = await client.channel.call(ProfileChannels.list, undefined);
      } catch (error) {
        // A host without the list (the plugin off there) has no other profile to show.
        if (notServed(error, ProfileChannels.list.id)) listed = [];
        else {
          // Any other failure keeps the profiles shown, so an open dialog and a name being typed stay.
          const before = untrack(() => get(listing));
          const after = listingFailed(before, asked);
          if (after === before) return;
          set(listing, after);
          return notify.report(error, "Could not list the profiles");
        }
      }
      set(listing, (now) => listingAnswered(now, asked, listed));
    });
    plugin.onCleanup(client.onConnect(refresh));
    const profiles = memo(() => get(listing).profiles);
    const current = () => profiles().find((profile) => profile.current);
    const named = (name: string) => profiles().find((profile) => profile.name === name);

    /** What runs for each profile: one thing at a time, so a profile is never opened or stopped twice at once. */
    const ops = stateOf<ProfileOps>(owner, new Map());
    const opFor = (name: string): ProfileOp => opOf(get(ops), name);
    /** Starts `tag` on `name` while nothing runs for it: the seq its end names, or undefined when refused. */
    const begin = (name: string, tag: "Opening" | "Stopping"): number | undefined => {
      const before = get(ops);
      const mine = ++seq;
      const after = beginOp(before, name, { _tag: tag, seq: mine });
      if (after === before) return undefined;
      set(ops, after);
      return mine;
    };
    const end = (name: string, mine: number) => set(ops, (now) => endOp(now, name, mine));

    /** Its dialog open now, with the profile it asks about. */
    const dialog = stateOf<ProfilesDialog>(owner, closed);
    /** Opens `next` (or closes, with `Closed`) as the page's dialog. */
    const show = (next: ProfilesDialog) =>
      batch(() => {
        set(dialog, next);
        dialogs.open(dialogId(next));
      });
    // It closes when the page shows another dialog or none, and the delete dialog when its profile goes, so the page
    // is never held modal by a dialog that draws nothing.
    effect(() => {
      const now = get(dialog);
      const next = reconcileDialog(now, dialogs.current(), profiles());
      if (next === now) return;
      untrack(() => {
        if (dialogs.current() === dialogId(now)) show(next);
        else set(dialog, next);
      });
    });

    /**
     * Opens `name`: in the desktop app, a window of its own; in a browser, a new tab at its address (this tab when the
     * browser refuses a new one), opened as the pick is made so no popup blocker takes it for one. Does nothing while
     * the profile is being opened or stopped.
     */
    const open = plugin.action("open profile", async (name: string) => {
      const mine = begin(name, "Opening");
      if (mine === undefined) return;
      try {
        if (desktop?.openProfile !== undefined) {
          await desktop.openProfile(name).catch((error: unknown) => notify.report(error, `Could not open the profile "${name}"`));
          return;
        }
        const tab = window.open("", "_blank");
        try {
          const opened = await client.channel.call(ProfileChannels.open, { name });
          const page = profilePage(window.location.href, opened);
          if (tab === null) window.location.assign(page);
          else {
            tab.opener = null;
            tab.location.href = page;
          }
        } catch (error) {
          tab?.close();
          notify.report(error, `Could not open the profile "${name}"`);
        }
      } finally {
        end(name, mine);
        refresh();
      }
    });

    /** Gives `profile` the name `title` to be shown by; blank gives it back its own. */
    const rename = plugin.action("rename profile", async (profile: ProfileInfo, title: string) => {
      if (title.trim() === (profile.title ?? "")) return;
      try {
        await client.channel.call(ProfileChannels.rename, { name: profile.name, title });
      } catch (error) {
        notify.report(error, `Could not rename ${profileTitle(profile)}`);
      }
      refresh();
    });

    /** Stops `profile`'s host. Does nothing while the profile is being opened or stopped. */
    const stop = plugin.action("stop profile", async (profile: ProfileInfo) => {
      const mine = begin(profile.name, "Stopping");
      if (mine === undefined) return;
      try {
        await client.channel.call(ProfileChannels.stop, { name: profile.name });
      } catch (error) {
        notify.report(error, `Could not stop ${profileTitle(profile)}`);
      } finally {
        end(profile.name, mine);
      }
      refresh();
    });

    const copy = plugin.action("copy", (text: string) => copyAndTell(notify, text));

    /** Gives `name` the picture `avatar` says, and lists them again. */
    const changePicture = async (name: string, avatar: AvatarChange) => {
      try {
        await client.channel.call(ProfileChannels.setAvatar, { name, avatar });
      } catch (error) {
        notify.report(error, `Could not change the picture of ${profileTitle(named(name) ?? { name, default: false })}`);
      }
      refresh();
    };
    const pickPicture = plugin.action("change profile picture", changePicture);
    const upload = plugin.action("upload profile picture", async (name: string, file: File) => {
      const url = await shrink(file).catch((error: unknown) => void notify.report(error, "Could not read that picture"));
      if (url !== undefined) await changePicture(name, { kind: "picture", url });
    });

    /**
     * A profile's avatar, which opens its choices: patterns made afresh each time, a picture of one's own, or the pattern
     * its name makes again.
     */
    const PicturePicker = view<{ readonly profile: ProfileInfo }>("PicturePicker", (h, props, model) => {
      const now = latest(model, "props", props);
      const input = local<HTMLInputElement | undefined>(model, "input", undefined);
      const seeds = local<readonly string[]>(model, "seeds", []);
      const own = props.profile.avatar.kind === "pattern" && props.profile.avatar.seed === props.profile.name;
      return [
        h.input
          .attrs({ type: "file", accept: "image/png,image/jpeg,image/webp,image/gif", hidden: "" })
          // Emptied after each choice, so choosing the same file again is a change again.
          .value("")
          .on("change", ({ files }) => {
            const file = files[0];
            if (file !== undefined) upload(now().profile.name, file);
            return undefined;
          })
          .onMount(ref<HTMLInputElement>((element) => set(input, element))),
        Popover(h, {
          label: `${profileTitle(props.profile)}'s picture`,
          tip: "Change its picture",
          triggerClass: "profiles-picture",
          menuClass: "profiles-picture-menu",
          placement: "bottom-start",
          onOpen: () => set(seeds, Array.from({ length: 8 }, randomSeed)),
          trigger: Avatar(h, props.profile.avatar, true),
          children: (h, close) => [
            h.div.class("profiles-patterns").children(
              get(seeds).map((seed) =>
                h.button
                  .key(seed)
                  .class("profiles-pattern-choice")
                  .attrs({ role: "menuitem", "aria-label": "Use this pattern" })
                  .on("click", () => {
                    close();
                    pickPicture(now().profile.name, { kind: "pattern", seed });
                    return undefined;
                  })
                  .children(Avatar(h, { kind: "pattern", seed }, true)),
              ),
            ),
            h.div.class("menu-sep").attr("role", "separator"),
            MenuItem(h, { label: "Upload a picture…", close, run: () => get(input)?.click() }, { key: "upload" }),
            own
              ? null
              : MenuItem(h, { label: "Use its name's pattern", close, run: () => pickPicture(now().profile.name, { kind: "default" }) }, { key: "default" }),
          ],
        }),
      ];
    });

    /**
     * Its rows of the settings button's menu: the profile this page is, the others to open, and the way to manage them.
     * They list again as the menu opens.
     */
    const Rows = view<{ readonly close: () => void }>("ProfileMenuRows", (h, props) => {
      const here = current();
      const others = profiles().filter((profile) => !profile.current);
      return [
        here === undefined
          ? null
          : h.div
              .class("profiles-current")
              .attr("role", "none")
              .children(Avatar(h, here.avatar, true), h.span.class("profiles-current-name tw:truncate").children(profileTitle(here))),
        h.div
          .class("menu-sep")
          .attr("role", "separator")
          .onMount(ref(() => void refresh())),
        h.div.class("menu-section").children("Other profiles"),
        ...others.map((profile) =>
          h.button
            .key(profile.name)
            .class("menu-item profiles-item")
            .attrs({ role: "menuitem", "data-tip": profile.running ? "Running: opens it" : "Not running: starts its host, then opens it" })
            .on("click", () => {
              props.close();
              open(profile.name);
              return undefined;
            })
            .children(
              Avatar(h, profile.avatar),
              h.span.class("menu-label").children(profileTitle(profile)),
              profile.running ? h.span.class("profiles-running").attr("aria-label", "running") : null,
            ),
        ),
        h.a
          .class("menu-item profiles-manage")
          .attrs({ role: "menuitem", href: router.href(SettingsRoute, { section: SECTION }) })
          .on("click", () => (props.close(), undefined))
          .children(h.span.class("menu-label").children("Manage profiles…")),
      ];
    });

    // The settings button's face and the top of its menu: which Lemma this is, once there is more than one.
    slots.add(SettingsMenu, {
      id: "profiles",
      when: () => profiles().length > 1 && current() !== undefined,
      face: {
        icon: view("ProfileFace", (h) => {
          const here = current();
          return here === undefined ? null : Avatar(h, here.avatar);
        }),
        label: () => {
          const here = current();
          return `Profile: ${here === undefined ? "" : profileTitle(here)}`;
        },
      },
      component: Rows,
    });

    /** Its name, edited in place: Enter or leaving keeps it, Escape does not; blank gives it back its own. */
    const NameField = view<{ readonly profile: ProfileInfo; readonly done: () => void }>("ProfileNameField", (h, props, model) => {
      const now = latest(model, "props", props);
      const draft = local(model, "draft", () => props.profile.title ?? "");
      return h.input
        .class("field profiles-name-field")
        .attrs({
          "aria-label": `Rename ${profileTitle(props.profile)}`,
          placeholder: ownTitle(props.profile),
          maxlength: String(MAX_TITLE_LENGTH),
        })
        .prop("value", get(draft))
        .on("input", ({ value }) => (set(draft, value), undefined))
        .onMount(
          ref<HTMLInputElement>((input) => {
            let finished = false;
            const finish = (keep: boolean) => {
              if (finished) return;
              finished = true;
              if (keep) rename(now().profile, input.value);
              now().done();
            };
            // Native listeners: Escape goes no further, and leaving keeps the name.
            const keydown = (event: KeyboardEvent) => {
              if (event.key === "Enter") finish(true);
              if (event.key === "Escape") {
                event.stopPropagation();
                finish(false);
              }
            };
            const blur = () => finish(true);
            input.addEventListener("keydown", keydown);
            input.addEventListener("blur", blur);
            input.focus();
            input.select();
            return () => {
              input.removeEventListener("keydown", keydown);
              input.removeEventListener("blur", blur);
            };
          }),
        );
    });

    /** A profile's row: its picture (which changes it), its name and state, opening it, and its menu. */
    const ProfileRow = view<{ readonly name: string }>("ProfileRow", (h, props, model) => {
      const editing = local(model, "editing", false);
      const profile = named(props.name);
      if (profile === undefined) return null;
      const command = profile.default ? "lemma" : `lemma --profile ${profile.name}`;
      const op = opFor(profile.name);
      const state =
        op._tag === "Stopping"
          ? "Stopping…"
          : op._tag === "Opening" && !profile.running
            ? "Starting…"
            : profile.current
              ? "Current"
              : profile.running
                ? "Running"
                : "Stopped";
      const home = profile.home;
      return h.div.class("setting-row profiles-row").children(
        h.span.class("setting-lead").children(PicturePicker(h, { props: { profile } })),
        h.span
          .class("setting-text")
          .children(
            get(editing)
              ? NameField(h, { props: { profile, done: () => set(editing, false) } })
              : h.span.class("setting-title profiles-name tw:truncate").children(profileTitle(profile)),
            h.span.class("setting-desc").children(state),
          ),
        h.span.class("setting-control").children(
          profile.current
            ? null
            : h.button
                .class("button small")
                .disabled(op._tag !== "Idle")
                .on("click", () => (open(profile.name), undefined))
                .children("Open"),
          Popover(h, {
            label: `${profileTitle(profile)} options`,
            tip: "Options",
            triggerClass: "button small",
            placement: "bottom-end",
            trigger: "Manage",
            children: (h, close) => [
              MenuItem(h, { label: "Rename", close, run: () => set(editing, true) }, { key: "rename" }),
              profile.running && !profile.current && op._tag === "Idle"
                ? MenuItem(h, { label: "Stop", close, run: () => stop(profile) }, { key: "stop" })
                : null,
              h.div.class("menu-sep").attr("role", "separator"),
              MenuItem(h, { label: "Copy command", close, run: () => copy(command) }, { key: "command" }),
              home ? MenuItem(h, { label: "Copy folder path", close, run: () => copy(home) }, { key: "home" }) : null,
              ...(!profile.default && !profile.current
                ? [
                    h.div.class("menu-sep").attr("role", "separator"),
                    MenuItem(
                      h,
                      {
                        label: "Delete…",
                        danger: true,
                        close,
                        run: () => show({ _tag: "Delete", name: profile.name }),
                      },
                      { key: "delete" },
                    ),
                  ]
                : []),
            ],
          }),
        ),
      );
    });

    slots.add(SettingsSections, {
      id: SECTION,
      order: 90,
      title: "Profiles",
      icon: iconView("laptop"),
      description: "Separate Lemmas on this machine, each with its own plugins, look, threads, and logins.",
      actions: view("NewProfileButton", (h) =>
        h.button
          .class("button small")
          .on("click", () => (show({ _tag: "New" }), undefined))
          .children(PlusIcon(h), " New profile"),
      ),
    });

    /** Which profiles there are, by what they are called: their rows are made again only when it changes, so a name being typed stays. */
    const listed = memo(() =>
      profiles()
        .map((profile) => `${profile.name}\n${profileTitle(profile)}`)
        .join("\n\n"),
    );
    slots.add(SettingsGroups, {
      id: "profiles.list",
      section: SECTION,
      entries: () => {
        listed();
        return untrack(() =>
          profiles().map((profile) => ({
            text: `profile ${profile.name} ${profileTitle(profile)} open rename stop delete picture avatar command folder`,
            view: view(`ProfileRow:${profile.name}`, (h) => ProfileRow(h, { props: { name: profile.name } })),
          })),
        );
      },
    });

    /** Makes a profile from the name it is to be shown by, its command-line name made from that. */
    const NewDialog = view<{ readonly close: () => void }>("NewProfileDialog", (h, props, model) => {
      const now = latest(model, "props", props);
      const title = local(model, "title", "");
      const problem = local<string | undefined>(model, "problem", undefined);
      const busy = local(model, "busy", false);
      const name = () =>
        profileNameFor(
          get(title),
          profiles().map((profile) => profile.name),
        );
      const wrong = () => titleProblem(get(title), { default: false });
      const make = owned(model, "make", () =>
        plugin.action("create profile", async () => {
          const wanted = get(title).trim();
          if (wanted === "" || wrong() !== undefined || get(busy)) return;
          set(busy, true);
          set(problem, undefined);
          try {
            // Its new row says it was made.
            await client.channel.call(ProfileChannels.create, { name: name(), title: wanted });
            now().close();
          } catch (error) {
            set(problem, errorMessage(error));
          } finally {
            set(busy, false);
          }
          refresh();
        }),
      );
      const text = get(problem) ?? wrong();
      return Dialog(h, {
        title: "New profile",
        onClose: props.close,
        class: "profiles-dialog",
        footer: [
          h.button
            .class("button")
            .on("click", () => (now().close(), undefined))
            .children("Cancel"),
          h.button
            .class("button button-primary")
            .attrs({ type: "submit", form: "profiles-new-form" })
            .disabled(get(title).trim() === "" || wrong() !== undefined || get(busy))
            .children(get(busy) ? "Making…" : "Make profile"),
        ],
        children: [
          h.form
            .class("profiles-form")
            .attr("id", "profiles-new-form")
            .on("submit", () => (make(), undefined))
            .children(
              h.input
                .class("field")
                .attrs({ "aria-label": "Name", placeholder: "Name", maxlength: String(MAX_TITLE_LENGTH), "data-autofocus": "" })
                .prop("value", get(title))
                .on("input", ({ value }) => (set(title, value), undefined)),
            ),
          text
            ? h.p.class("profiles-dialog-text profiles-problem").children(text)
            : h.p.class("profiles-dialog-text muted").children("A separate Lemma with its own plugins, look, threads, and logins."),
        ],
      });
    });

    /** Asks before deleting a profile, saying what goes with it, and stops its host first. */
    const DeleteDialog = view<{ readonly profile: ProfileInfo; readonly close: () => void }>("DeleteProfileDialog", (h, props, model) => {
      const now = latest(model, "props", props);
      const busy = local(model, "busy", false);
      const problem = local<string | undefined>(model, "problem", undefined);
      const remove = owned(model, "remove", () =>
        plugin.action("delete profile", async () => {
          const { profile, close } = now();
          const { name } = profile;
          const title = profileTitle(profile);
          set(busy, true);
          set(problem, undefined);
          try {
            await client.channel.call(ProfileChannels.remove, { name });
          } catch (error) {
            set(busy, false);
            return set(problem, errorMessage(error));
          }
          // The desktop app closes its windows, and forgets what their pages kept.
          await desktop?.profileRemoved?.(name).catch(() => undefined);
          notify.toast({ level: "info", message: `Deleted ${title}` });
          close();
          refresh();
        }),
      );
      const isBusy = get(busy);
      const failed = get(problem);
      return Dialog(h, {
        title: `Delete ${profileTitle(props.profile)}?`,
        onClose: () => {
          if (!get(busy)) now().close();
        },
        closeOnBackdrop: !isBusy,
        class: "profiles-dialog",
        footer: [
          h.button
            .class("button")
            .attr("data-autofocus", "")
            .disabled(isBusy)
            .on("click", () => (now().close(), undefined))
            .children("Cancel"),
          h.button
            .class("button button-danger")
            .disabled(isBusy)
            .on("click", () => (remove(), undefined))
            .children(isBusy ? "Deleting…" : "Delete profile"),
        ],
        children: [
          h.p
            .class("profiles-dialog-text")
            .children(`Its threads, config, plugins, and logins go with it, for good${props.profile.running ? ", and its host is stopped first" : ""}.`),
          props.profile.home ? h.p.class("profiles-dialog-text muted").children(h.code(props.profile.home)) : null,
          failed ? h.p.class("profiles-dialog-text profiles-problem").children(failed) : null,
        ],
      });
    });

    /** Closes `which` while it is the dialog open: a call ending after another dialog took its place leaves that one. */
    const closeIf = (which: (open: ProfilesDialog) => boolean) => () => {
      if (which(untrack(() => get(dialog)))) show(closed);
    };
    const closeNew = closeIf((open) => open._tag === "New");
    slots.add(Layers, {
      id: NEW_DIALOG,
      order: 36,
      component: view("NewProfileLayer", (h) =>
        get(dialog)._tag === "New" && dialogs.current() === NEW_DIALOG ? NewDialog(h, { props: { close: closeNew } }) : null,
      ),
    });
    slots.add(Layers, {
      id: DELETE_DIALOG,
      order: 36,
      component: view("DeleteProfileLayer", (h) => {
        const open = get(dialog);
        const profile = open._tag === "Delete" && dialogs.current() === DELETE_DIALOG ? named(open.name) : undefined;
        if (profile === undefined) return null;
        // Keyed by the profile: another one asked about is a dialog of its own.
        return DeleteDialog(h, {
          key: profile.name,
          props: { profile, close: closeIf((now) => now._tag === "Delete" && now.name === profile.name) },
        });
      }),
    });
  },
});
