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

/** `SvgDropPart`: a button that reads the SVG file picked with a click, or dropped on it. Made with the plugin's handle, whose `action` reads it. */
export const makeSvgDrop = (plugin: KitHandle) => {
  const take = plugin.action("read an SVG file", async (props: SvgDropProps, reading: Promise<SvgFile | undefined>) => {
    const read = await reading;
    if (read === undefined) return;
    props.onProblem("problem" in read ? read.problem : undefined);
    if ("svg" in read) props.onSvg(read.svg);
  });
  return view<SvgDropProps>("SvgDrop", (h, props, model) => {
    const over = local(model, "over", false);
    const now = latest(model, "props", props);
    return h.button
      .attrs({ type: "button", class: props.class, "aria-label": props.label, "data-tip": props.tip, "data-over": get(over) ? "" : undefined })
      .on("click", () => (take(props, pickSvg()), undefined))
      .onMount(
        ref<HTMLButtonElement>((button) => {
          // Native listeners: a dropped file is any file, which Effect UI's drop targets, typed by what they accept, do not take.
          const dragover = (event: DragEvent) => {
            event.preventDefault();
            set(over, true);
          };
          const dragleave = () => set(over, false);
          const drop = (event: DragEvent) => {
            event.preventDefault();
            set(over, false);
            const file = event.dataTransfer?.files[0];
            if (file !== undefined) take(now(), readSvg(file));
          };
          button.addEventListener("dragover", dragover);
          button.addEventListener("dragleave", dragleave);
          button.addEventListener("drop", drop);
          return () => {
            button.removeEventListener("dragover", dragover);
            button.removeEventListener("dragleave", dragleave);
            button.removeEventListener("drop", drop);
          };
        }),
      )
      .children(props.children);
  });
};
