import { ThreadActions, sessionTitle } from "@lemma/threads";
import type { SidebarRowProps, ThreadAttention, ThreadDraft } from "@lemma/threads";
import type { SessionInfo } from "@lemma/sessions";
import { ActionMenu } from "@lemma/frame";
import { get, latest, local, owned, peek, ref, set, view } from "@lemma/web";
import type { Content, LiveH, WebPluginContext } from "@lemma/web";
import {
  AlertIcon,
  ArchiveIcon,
  CheckIcon,
  GitBranchIcon,
  PenSquareIcon,
  PinIcon,
  PinOffIcon,
  Popover,
  QuestionIcon,
  RedoIcon,
  Spinner,
  WorktreeIcon,
  XIcon,
} from "@lemma/look";
import { elapsed, plural } from "@lemma/web/format";
import { shortAge } from "./list.ts";

/** How long the pointer rests on a row before its details show, and how soon after one closes the next opens at once. */
const CARD_DELAY = 150;
const CARD_CHAIN = 400;

/** When a row's details last closed, so pointing at the next one shows its own at once. */
let cardClosedAt = 0;
/** Where the pointer last moved over a row: one moved under a still pointer (a thread made or archived above it) shows no details. */
let pointerAt = { x: Number.NaN, y: Number.NaN };

/** What a row shows of what its thread asks of the person (`Threads.attention`). */
export const attentionProps = (attention: ThreadAttention | undefined) => ({
  attention,
  runningSince: attention?.state === "working" ? attention.since : undefined,
  unread: attention?.state === "done" || attention?.state === "failed",
  waiting: attention?.state === "waiting" ? attention.label : undefined,
});

/** A plain click, which opens a row here; with a modifier, or another button, the browser opens the link elsewhere. */
const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/**
 * Its state where the time goes, as T3 Code shows it, the most pressing first: what it waits on the person for, a
 * running turn and its time, a turn that failed or finished and is not yet seen; else how long ago it was used.
 */
export const Status = (
  h: LiveH,
  props: Pick<SidebarRowProps, "session" | "now" | "running" | "runningSince" | "unread" | "attention" | "waiting"> & { readonly since?: number | undefined },
): Content => {
  if (props.waiting)
    return h.span.class("thread-when thread-state").attrs({ "data-state": "waiting", role: "status" }).children(QuestionIcon(h), props.waiting);
  if (props.running)
    return h.span
      .class("thread-when thread-state")
      .attr("data-state", "working")
      .children(
        Spinner(h),
        h.span.attr("role", "status").children("Working"),
        props.runningSince ? h.span.attr("aria-hidden", "true").children(elapsed(props.runningSince, props.now)) : null,
      );
  const failed = props.attention?.state === "failed" ? props.attention.label : undefined;
  if (failed) return h.span.class("thread-when thread-state").attrs({ "data-state": "failed", role: "status" }).children(AlertIcon(h), failed);
  if (props.unread) return h.span.class("thread-when thread-state").attrs({ "data-state": "done", role: "status" }).children(CheckIcon(h), "Done");
  return h.span.class("thread-when").children(shortAge(props.since ?? props.session.updatedAt, props.now));
};

/** What a row says of its state in its details: at work, archived, a turn's end not yet seen, or its last use. */
const stateWords = (props: SidebarRowProps, archived: boolean): string =>
  props.running
    ? "Working"
    : archived
      ? "Archived"
      : props.attention?.state === "failed"
        ? `${props.attention.label}, not yet seen`
        : props.unread
          ? "Finished, not yet seen"
          : "Last used";

/** The room the buttons under the pointer take at a line's end (a card's second, a slim row's one), which it stops short of then. */
const ARCHIVE_ROOM = 80;
const UNARCHIVE_ROOM = 92;
const PIN_ROOM = 26;
const DISCARD_ROOM = 76;

/** Its branch, after the icon of a worktree or a branch. */
const branchIcon = (h: LiveH, worktree: boolean | undefined) => (worktree ? WorktreeIcon(h) : GitBranchIcon(h));

/**
 * A row's details, beside it while the pointer rests on it: its title, project, branch, and what it is doing or did
 * last, since when. While they show, typing anywhere puts them away (what is typed, `input`: the page's keys are the
 * keymap's), as `away` does.
 */
const Details = (
  h: LiveH,
  props: SidebarRowProps & { readonly at: DOMRect; readonly archived: boolean; readonly since: number },
  away: (element: HTMLElement) => () => void,
): Content =>
  h.div
    .key("details")
    .class("thread-details")
    // Level with the row; near the window's foot it grows upward from the row's bottom instead.
    .style(
      props.at.top + 200 > window.innerHeight
        ? { left: `${props.at.right + 6}px`, bottom: `${window.innerHeight - props.at.bottom}px` }
        : { left: `${props.at.right + 6}px`, top: `${props.at.top}px` },
    )
    .attr("aria-hidden", "true")
    .onMount(ref(away))
    .children(
      h.div.class("thread-details-title").children(sessionTitle(props.session)),
      h.div.class("thread-details-line").children(props.project),
      props.branch ? h.div.class("thread-details-line").children(branchIcon(h, props.worktree), props.branch) : null,
      props.waiting ? h.div.class("thread-details-line waiting").children(props.waiting) : null,
      h.div
        .class("thread-details-line muted")
        .children(
          stateWords(props, props.archived),
          props.running && props.runningSince !== undefined ? ` for ${elapsed(props.runningSince, props.now)}` : "",
          props.running ? "" : ` ${shortAge(props.since, props.now) === "now" ? "just now" : `${shortAge(props.since, props.now)} ago`}`,
        ),
    );

/** What a row keeps of its own between draws: its elements, its menu's opener, and the details' timer. */
interface RowBag {
  row: HTMLElement | undefined;
  link: HTMLAnchorElement | undefined;
  openMenu: (() => void) | undefined;
  waiting: (() => void) | undefined;
  /** Renaming ended from the keyboard: the field's going blurs it, which then neither saves nor saves again. */
  ended: boolean;
  /** Renaming ended from the keyboard (Enter, Escape): focus goes back to the row once it is drawn again, not to the page. */
  refocus: boolean;
}

/**
 * The default `sidebar.row` part: a card of two lines, its title alone, so nothing cuts it short, then its project and
 * branch with its age or state at the end; a slim row once archived. Under the pointer a card offers to pin (or unpin) it and to archive it (an archived row,
 * to unarchive it), and after a moment shows its details beside it. A pen marks a prompt written in it and not sent. A
 * right-click opens its menu; a double-click renames it.
 */
export const makeThreadRow = (plugin: Pick<WebPluginContext<unknown>, "after" | "listen">) =>
  view<SidebarRowProps>("ThreadRow", (h, props, model) => {
    const now = latest(model, "props", props);
    const editing = local(model, "editing", false);
    const details = local<DOMRect | undefined>(model, "details", undefined);
    const bag = owned<RowBag>(model, "bag", () => ({ row: undefined, link: undefined, openMenu: undefined, waiting: undefined, ended: false, refocus: false }));
    const archived = props.session.archived === true;
    /** What its age counts from: its archiving once archived, else its last use. */
    const since = archived ? (props.archivedAt ?? props.session.updatedAt) : props.session.updatedAt;
    const commit = (value: string) => {
      set(editing, false);
      const current = now();
      if (value.trim() !== "" && value.trim() !== current.session.title) current.rename(value);
    };
    /** The pointer moving over it, not a row moving under the pointer, shows its details after a moment. */
    const point = (event: PointerEvent) => {
      const moved = event.clientX !== pointerAt.x || event.clientY !== pointerAt.y;
      pointerAt = { x: event.clientX, y: event.clientY };
      if (!moved || event.pointerType === "touch" || peek(details) !== undefined || bag.waiting !== undefined) return;
      const show = () => {
        bag.waiting = undefined;
        if (bag.row !== undefined) set(details, bag.row.getBoundingClientRect());
      };
      if (Date.now() - cardClosedAt < CARD_CHAIN) show();
      else bag.waiting = plugin.after(CARD_DELAY, show);
    };
    const leave = () => {
      bag.waiting?.();
      bag.waiting = undefined;
      if (peek(details) !== undefined) cardClosedAt = Date.now();
      set(details, undefined);
    };
    const title = sessionTitle(props.session);
    const pinned = props.session.pinned === true && !archived;
    /** What the buttons under the pointer take: pinning or unpinning, then archiving or unarchiving. */
    const room = (props.pin === undefined ? 0 : PIN_ROOM) + (props.archive === undefined ? 0 : archived ? UNARCHIVE_ROOM : ARCHIVE_ROOM);
    const titleSpan = h.span.class("thread-title", props.session.title === undefined && "untitled").children(title);

    if (get(editing))
      return h.input
        .key("rename")
        .class("thread-rename")
        .attr("aria-label", "Thread title")
        .onMount(
          ref<HTMLInputElement>((input) => {
            bag.ended = false;
            input.value = now().session.title ?? "";
            queueMicrotask(() => {
              input.focus();
              input.select();
            });
            const keydown = (event: KeyboardEvent) => {
              if (event.key === "Enter") {
                bag.ended = true;
                bag.refocus = true;
                commit(input.value);
              } else if (event.key === "Escape") {
                // Cancelled: the title stays as it was.
                event.preventDefault();
                event.stopPropagation();
                bag.ended = true;
                bag.refocus = true;
                set(editing, false);
              }
            };
            const blur = () => {
              if (!bag.ended) commit(input.value);
            };
            input.addEventListener("keydown", keydown);
            input.addEventListener("blur", blur);
            return () => {
              input.removeEventListener("keydown", keydown);
              input.removeEventListener("blur", blur);
            };
          }),
        );

    const shown = get(details);
    return h.div
      .key("row")
      .class("thread-row", props.active && "active", archived && "slim", props.running && "running", props.unread && "unread", props.drafted && "drafted")
      .style({ "--hover-room": `${room}px` })
      .onMount(
        ref<HTMLDivElement>((row) => {
          bag.row = row;
          if (bag.refocus) {
            bag.refocus = false;
            bag.link?.focus({ preventScroll: true });
          }
          const contextmenu = (event: MouseEvent) => {
            leave();
            if (now().actions.length === 0) return;
            event.preventDefault();
            bag.openMenu?.();
          };
          row.addEventListener("pointermove", point);
          row.addEventListener("pointerleave", leave);
          row.addEventListener("keydown", leave);
          row.addEventListener("contextmenu", contextmenu);
          return () => {
            row.removeEventListener("pointermove", point);
            row.removeEventListener("pointerleave", leave);
            row.removeEventListener("keydown", leave);
            row.removeEventListener("contextmenu", contextmenu);
            leave();
            if (bag.row === row) bag.row = undefined;
          };
        }),
      )
      .children(
        h.a
          .class("thread-open")
          .attrs({ href: props.href, draggable: "false", "data-session-row": "", "aria-current": props.active ? "page" : undefined })
          .on("dblclick", () => (set(editing, true), undefined))
          .onMount(
            ref<HTMLAnchorElement>((link) => {
              bag.link = link;
              const click = (event: MouseEvent) => {
                // A plain click opens it here; with a modifier, the browser opens the link elsewhere.
                if (!plainClick(event)) return;
                event.preventDefault();
                leave();
                now().select();
              };
              link.addEventListener("click", click);
              return () => {
                link.removeEventListener("click", click);
                if (bag.link === link) bag.link = undefined;
              };
            }),
          )
          .children(
            archived
              ? h.span.class("thread-line").children(titleSpan, Status(h, { ...props, since }))
              : [
                  h.span
                    .class("thread-line")
                    .children(
                      titleSpan,
                      pinned ? h.span.class("thread-pin").attr("data-tip", "Pinned").children(PinIcon(h)) : null,
                      props.drafted
                        ? h.span
                            .class("thread-drafted")
                            .attrs({ role: "img", "aria-label": "Unsent prompt", "data-tip": "Unsent prompt" })
                            .children(PenSquareIcon(h))
                        : null,
                    ),
                  h.span
                    .class("thread-meta")
                    .children(
                      h.span
                        .class("thread-place")
                        .children(
                          h.span.class("thread-project").children(props.project),
                          ...(props.branch ? [branchIcon(h, props.worktree), h.span.class("thread-branch").children(props.branch)] : []),
                        ),
                      props.shortcut ? h.span.class("thread-when thread-shortcut").children(props.shortcut) : Status(h, props),
                    ),
                ],
          ),
        // Under the pointer, in place of the time: pin or unpin it, and archive it (or bring an archived one back).
        h.span.class("thread-hover").children(
          props.pin === undefined
            ? null
            : h.button
                .class("thread-hover-button")
                .attrs({ "aria-label": pinned ? `Unpin ${title}` : `Pin ${title}`, "data-tip": pinned ? "Unpin" : "Pin" })
                .on("click", () => (now().pin?.(), undefined))
                .children(pinned ? PinOffIcon(h) : PinIcon(h)),
          props.archive === undefined
            ? null
            : h.button
                .class("thread-hover-button thread-archive")
                .attr("aria-label", archived ? `Unarchive ${title}` : `Archive ${title}`)
                .on("click", () => {
                  leave();
                  now().archive?.();
                  return undefined;
                })
                .children(archived ? RedoIcon(h) : ArchiveIcon(h), archived ? "Unarchive" : "Archive"),
        ),
        shown === undefined ? null : Details(h, { ...props, at: shown, archived, since }, () => plugin.listen(document, "input", leave, { capture: true })),
        // Opened by a right-click; the trigger itself stays out of sight.
        props.actions.length > 0
          ? Popover(h, {
              label: "Thread actions",
              trigger: h.span(),
              triggerClass: "thread-menu-anchor",
              placement: "bottom-start",
              controller: (handle) => (bag.openMenu = handle.open),
              children: (h, close) =>
                ActionMenu(h, {
                  props: { subject: props.session, control: { rename: () => set(editing, true) }, slot: ThreadActions, actions: props.actions, close },
                }),
            })
          : null,
      );
  });

export interface DraftRowProps {
  readonly session: SessionInfo;
  readonly draft: ThreadDraft | undefined;
  readonly project: string;
  readonly active: boolean;
  readonly href: string;
  readonly select: () => void;
  readonly discard: () => void;
}

/** A new thread left mid-prompt: the prompt's first line and its project; under the pointer, Discard deletes it. */
export const DraftRow = view<DraftRowProps>("DraftRow", (h, props, model) => {
  const now = latest(model, "props", props);
  const line = props.draft?.text.trim().split("\n", 1)[0] ?? "";
  const images = props.draft?.images.length ?? 0;
  const preview = line !== "" ? line : images > 0 ? plural(images, "image") : "New thread";
  return h.div
    .class("thread-row draft", props.active && "active")
    .style({ "--hover-room": `${DISCARD_ROOM}px` })
    .children(
      h.a
        .class("thread-open")
        .attrs({
          href: props.href,
          draggable: "false",
          "data-session-row": "",
          "aria-current": props.active ? "page" : undefined,
          "aria-label": `Unsent prompt: ${preview}`,
        })
        .onMount(
          ref<HTMLAnchorElement>((link) => {
            const click = (event: MouseEvent) => {
              if (!plainClick(event)) return;
              event.preventDefault();
              now().select();
            };
            link.addEventListener("click", click);
            return () => link.removeEventListener("click", click);
          }),
        )
        .children(
          h.span.class("thread-line").children(h.span.class("thread-drafted").children(PenSquareIcon(h)), h.span.class("thread-title").children(preview)),
          h.span
            .class("thread-meta")
            .children(
              h.span.class("thread-place").children(h.span.class("thread-project").children(props.project)),
              h.span.class("thread-when").children("Draft"),
            ),
        ),
      h.span.class("thread-hover").children(
        h.button
          .class("thread-hover-button thread-archive")
          .attr("aria-label", `Discard ${preview}`)
          .on("click", () => (props.discard(), undefined))
          .children(XIcon(h), "Discard"),
      ),
    );
});
