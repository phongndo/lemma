import type { ToolBodyProps, ToolView } from "@lemma/threads";
import { MaximizeIcon, SidebarIcon } from "@lemma/look";
import { get, local, owned, ref, set, view } from "@lemma/web";
import { generation } from "./frame.ts";
import type { HtmlFrame } from "./frame.ts";
import { pageOf } from "./page.ts";
import type { RenderedPage } from "./page.ts";
import type { DrawnPage, Pages } from "./pages.ts";

/** Room the buttons take beside a page, their gap to it included. */
const BESIDE = 48;

/** Whether a box clips what sticks out of it sideways: it scrolls or hides overflow, or contains its paint (a turn the chat skips drawing while out of view does). */
const clips = (style: CSSStyleDeclaration) =>
  style.overflowX !== "visible" || style.contentVisibility === "auto" || style.contentVisibility === "hidden" || /paint|content|strict/.test(style.contain);

/** The boxes around `element` that clip what sticks out sideways (its turn, the chat's scroller), besides the window. */
const clipsOf = (element: HTMLElement): HTMLElement[] => {
  const found: HTMLElement[] = [];
  for (let at = element.parentElement; at !== null; at = at.parentElement) if (clips(getComputedStyle(at))) found.push(at);
  return found;
};

/**
 * A page in the chat, as tall as it is up to its cap, with its buttons (full screen, and the thread's pane) shown while
 * the pointer is over it or one has focus, kept in view at the top of the chat while the page runs on below it: beside
 * the page where the chat has room, so they cover none of it, else over its top right. A link to a place in the page
 * scrolls the chat to it.
 */
const makeDrawnPageFigure = (HtmlFrame: HtmlFrame) =>
  view<{ readonly call: string; readonly page: RenderedPage; readonly pages: Pages }>("DrawnPageFigure", (h, props, model) => {
    // The page as first drawn: what the chat registers, and what the buttons open.
    const drawn = owned<DrawnPage>(model, "drawn", () => ({ key: props.call, page: props.page }));
    const mark = owned<{ element: HTMLSpanElement | undefined }>(model, "mark", () => ({ element: undefined }));
    const beside = local(model, "beside", false);
    const pages = props.pages;
    const reveal = (top: number) => {
      const element = mark.element;
      if (element === undefined) return;
      element.style.top = `${Math.round(top)}px`;
      element.scrollIntoView({ block: "start", behavior: "smooth" });
    };
    return h.figure
      .class("html-render")
      .attr("aria-label", props.page.title)
      .onMount(
        ref<HTMLElement>((figure) => {
          const undraw = pages.draw(drawn);
          const clipping = clipsOf(figure);
          const fit = () => {
            const right = Math.min(innerWidth, ...clipping.map((box) => box.getBoundingClientRect().left + box.clientLeft + box.clientWidth));
            set(beside, right - figure.getBoundingClientRect().right >= BESIDE);
          };
          // The chat's box resizing (the window, the pane opening) moves the room beside the page.
          const watch = new ResizeObserver(fit);
          watch.observe(figure);
          for (const box of clipping) watch.observe(box);
          return () => {
            watch.disconnect();
            undraw();
          };
        }),
      )
      .children(
        HtmlFrame(h, {
          props: {
            html: props.page.html,
            title: props.page.title,
            height: props.page.height,
            known: (width) => pages.known(props.call, width),
            onHeight: (width, height) => pages.took(props.call, width, height),
            onReveal: reveal,
          },
        }),
        h.span
          .class("html-render-mark")
          .attr("aria-hidden", "true")
          .onMount(
            ref<HTMLSpanElement>((element) => {
              mark.element = element;
              return () => (mark.element = undefined);
            }),
          ),
        h.div.class("html-render-rail", get(beside) && "beside").children(
          h.div.class("html-render-actions").children(
            h.button
              .class("icon-button")
              .attrs({ type: "button", "aria-label": "Open full screen", "data-tip": "Full screen" })
              .on("click", () => (pages.view(drawn), undefined))
              .children(MaximizeIcon(h)),
            pages.canOpenInPane()
              ? h.button
                  .class("icon-button")
                  .attrs({ type: "button", "aria-label": "Open in the pane", "data-tip": "Open in the pane" })
                  .on("click", () => (pages.openInPane(drawn), undefined))
                  .children(SidebarIcon(h))
              : null,
          ),
        ),
      );
  });

/** The page itself, where the reader sees it: after the fold holding the call, or under its line. */
const makeHtmlDisplay = (pages: Pages, HtmlFrame: HtmlFrame) => {
  const DrawnPageFigure = makeDrawnPageFigure(HtmlFrame);
  return view<ToolBodyProps>("HtmlDisplay", (h, props, model) => {
    const page = props.result?.isError === true ? undefined : pageOf(props.result?.details);
    // The same page read again (its result passed on anew) keeps its frame: a new one would load it again.
    const shown = generation(model, "page", page, (a, b) => a?.html === b?.html && a?.title === b?.title && a?.height === b?.height);
    return page === undefined ? null : DrawnPageFigure(h, { key: `page-${shown}`, props: { call: props.id, page, pages } });
  });
};

/** A call opened, in the chat and the trajectory: what became of it, and the page's source on request. */
const HtmlBody = view<ToolBodyProps>("HtmlBody", (h, props, model) => {
  const source = local(model, "source", false);
  const page = pageOf(props.result?.details);
  const html = page?.html ?? (typeof props.args?.html === "string" ? props.args.html : "");
  const error = props.result?.isError === true ? props.result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(" ") : undefined;
  return h.div.class("html-render-body").children(
    error ? h.p.class("muted small").children(`Not shown: ${error}`) : null,
    page !== undefined && page.missingImages.length > 0
      ? h.p.class("muted small").children("Images not inlined: ", ...page.missingImages.flatMap((path, index) => [index > 0 ? ", " : "", h.code(path)]))
      : null,
    ...(html !== ""
      ? [
          h.button
            .class("link-button small")
            .attrs({ type: "button", "aria-expanded": String(get(source)) })
            .on("click", () => (set(source, (open) => !open), undefined))
            .children(get(source) ? "Hide source" : "Show source"),
          get(source) ? h.pre.class("html-render-source").children(html) : null,
        ]
      : []),
  );
});

/** How the chat and the trajectory show an `html_render` call: its title on the line, and the page outside the fold. */
export const htmlRenderView = (pages: Pages, HtmlFrame: HtmlFrame): ToolView => ({
  icon: "image",
  summary: (args) => (typeof args?.title === "string" && args.title !== "" ? { primary: args.title } : {}),
  streaming: "title",
  action: ["showed", "page", "pages"],
  body: HtmlBody,
  display: makeHtmlDisplay(pages, HtmlFrame),
});
