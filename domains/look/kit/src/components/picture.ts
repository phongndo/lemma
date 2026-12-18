import { get, latest, local, ref, set, view } from "@lemma/web";
import { pickSvg, readSvg } from "@lemma/look";
import type { PictureProps, SvgDropProps, SvgFile } from "@lemma/look";
import type { KitHandle } from "./handle.ts";

/**
 * `PicturePart`: the image, or its fallback once there is none that loads. With a dark one, both are drawn and the
 * stylesheet hides the one the theme does not use (`.picture-light`, `.picture-dark`); one that fails to load goes, the
 * other standing in for it.
 */
export const Picture = view<PictureProps>("Picture", (h, props, model) => {
  const failed = local<readonly string[]>(model, "failed", []);
  const usable = (src: string | undefined) => (src === undefined || get(failed).includes(src) ? undefined : src);
  const image = (key: string, src: string, shownOn: "light" | "dark" | undefined) =>
    h.img
      .key(key)
      .attrs({
        class: shownOn === undefined ? undefined : `picture-${shownOn}`,
        src,
        alt: "",
        loading: "lazy",
        referrerpolicy: "no-referrer",
      })
      .on("error", () => (set(failed, (all) => [...all, src]), undefined));
  const light = usable(props.src);
  const dark = usable(props.dark);
  if ((light ?? dark) === undefined) return props.fallback;
  const both = light !== undefined && dark !== undefined;
  return [
    light === undefined ? null : image("light", light, both ? "light" : undefined),
    dark === undefined ? null : image("dark", dark, both ? "dark" : undefined),
  ];
});

/**
 * Whether a file is dragged over an SVG drop. A drag entering one of its children enters it again before leaving the
 * button itself, so `depth` counts the enters not yet left: the drag is over until the last of them leaves.
 */
export type Drop = { readonly _tag: "Idle" } | { readonly _tag: "Over"; readonly depth: number };

/** What moves a drop's state: a drag entering or leaving it or one of its children, or ending on it (dropped). */
export type DropMove = { readonly _tag: "Entered" } | { readonly _tag: "Left" } | { readonly _tag: "Dropped" };

export const DropIdle: Drop = { _tag: "Idle" };

/** The state after `move`. */
export const dropMoved = (drop: Drop, move: DropMove): Drop => {
  switch (move._tag) {
    case "Entered":
      return { _tag: "Over", depth: (drop._tag === "Over" ? drop.depth : 0) + 1 };
    case "Left":
      return drop._tag === "Over" && drop.depth > 1 ? { _tag: "Over", depth: drop.depth - 1 } : DropIdle;
    case "Dropped":
      return DropIdle;
  }
};

/** `SvgDropPart`: a button that reads the SVG file picked with a click, or dropped on it. Made with the plugin's handle, whose `action` reads it. */
export const makeSvgDrop = (plugin: KitHandle) => {
  const take = plugin.action("read an SVG file", async (props: SvgDropProps, reading: Promise<SvgFile | undefined>) => {
    const read = await reading;
    if (read === undefined) return;
    props.onProblem("problem" in read ? read.problem : undefined);
    if ("svg" in read) props.onSvg(read.svg);
  });
  return view<SvgDropProps>("SvgDrop", (h, props, model) => {
    const drop = local<Drop>(model, "drop", DropIdle);
    const now = latest(model, "props", props);
    const over = get(drop)._tag === "Over";
    return h.button
      .attrs({ type: "button", class: props.class, "aria-label": props.label, "data-tip": props.tip, "data-over": over ? "" : undefined })
      .on("click", () => (take(props, pickSvg()), undefined))
      .onMount(
        ref<HTMLButtonElement>((button) => {
          // Native listeners: a dropped file is any file, which Effect UI's drop targets, typed by what they accept, do not take.
          // Its children's drag events bubble to it, so a drag onto one enters again before it leaves (`Drop`).
          const move = (next: DropMove) => set(drop, (now) => dropMoved(now, next));
          const dragenter = (event: DragEvent) => {
            event.preventDefault();
            move({ _tag: "Entered" });
          };
          // Taken, so the file can drop here.
          const dragover = (event: DragEvent) => event.preventDefault();
          const dragleave = () => move({ _tag: "Left" });
          const dropped = (event: DragEvent) => {
            event.preventDefault();
            move({ _tag: "Dropped" });
            const file = event.dataTransfer?.files[0];
            if (file !== undefined) take(now(), readSvg(file));
          };
          button.addEventListener("dragenter", dragenter);
          button.addEventListener("dragover", dragover);
          button.addEventListener("dragleave", dragleave);
          button.addEventListener("drop", dropped);
          return () => {
            button.removeEventListener("dragenter", dragenter);
            button.removeEventListener("dragover", dragover);
            button.removeEventListener("dragleave", dragleave);
            button.removeEventListener("drop", dropped);
          };
        }),
      )
      .children(props.children);
  });
};
