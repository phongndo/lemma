import { HTML_THEME_VARIABLES, HtmlMessages, htmlBootstrap, htmlThemeCss, withHtmlBootstrap } from "@lemma/tools/html";
import { get, latest, local, owned, ref, set, view } from "@lemma/web";
import type { LiveModel, WebPluginContext } from "@lemma/web";
import { currentTheme, currentToken, onLookChange } from "@lemma/web/paint";
import { frameHeight, openable, SETTLE_MS, SHRINK_MS } from "./page.ts";

/** The app's theme now, as a page's CSS: its tokens' values, which name no other token once computed. */
export const appThemeCss = (): string => htmlThemeCss(Object.fromEntries(HTML_THEME_VARIABLES.map((name) => [name, currentToken(name)])), currentTheme());

/**
 * A count that goes up each time `value` stops being `same` as the one before, for an instance's view to key what it
 * draws from `value` by: the same page read again keeps its frame, as a new one would load it again.
 */
export const generation = <T>(model: LiveModel, name: string, value: T, same: (a: T, b: T) => boolean): number => {
  const held = owned(model, name, () => ({ value, count: 0 }));
  if (!same(held.value, value)) {
    held.value = value;
    held.count++;
  }
  return held.count;
};

/** What a frame uses of its plugin's handle: its listeners, timers, and actions are the plugin's. */
export type FrameHandle = Pick<WebPluginContext<unknown>, "listen" | "after" | "action">;

export interface HtmlFrameProps {
  readonly html: string;
  readonly title: string;
  /** The most the frame grows to, the rest scrolling inside it: the call's `height`. */
  readonly height?: number | undefined;
  /** It fills its box, the page scrolling inside it (full screen, a tab of the pane), rather than taking the page's height. */
  readonly fill?: boolean | undefined;
  /** The height the frame took before at about `width`, to start at rather than grow to (`recallHeight`). */
  readonly known?: ((width: number) => number | undefined) | undefined;
  /** The frame now takes `height` at `width`, for `known` to say the next time it is drawn. */
  readonly onHeight?: ((width: number, height: number) => void) | undefined;
  /** The person followed a link to a place in the page, which is now `top` px below the frame's top (within the frame): bring it into view. */
  readonly onReveal?: ((top: number) => void) | undefined;
  /** Escape was pressed in the page, which did not take it. */
  readonly onEscape?: (() => void) | undefined;
}

/**
 * Has a plugin's frames follow the app's look, with one subscription to its changes (`onLookChange`) for them all, held
 * while any is drawn. Each change computes the theme once and posts it to every frame. Call the result with a frame as
 * it is drawn, and what that returns as the frame goes.
 */
const followLook = (plugin: FrameHandle) => {
  const frames = new Set<HTMLIFrameElement>();
  let unfollow: (() => void) | undefined;
  const post = plugin.action("follow the look in a page", () => {
    const css = appThemeCss();
    for (const frame of frames) frame.contentWindow?.postMessage({ type: HtmlMessages.theme, css }, "*");
  });
  return (frame: HTMLIFrameElement) => {
    frames.add(frame);
    unfollow ??= onLookChange(post);
    return () => {
      frames.delete(frame);
      if (frames.size > 0) return;
      unfollow?.();
      unfollow = undefined;
    };
  };
};

/** What a frame fixes when it is first drawn: its page, whether it fills its box, and how it sizes. */
interface Fixed {
  readonly fill: boolean;
  readonly sizing: ReturnType<typeof frameHeight>;
  readonly srcdoc: string;
  frame: HTMLIFrameElement | undefined;
}

/**
 * A page in a frame of its own: `sandbox="allow-scripts allow-forms"` and never `allow-same-origin`, so its scripts run
 * in an opaque origin with no reach into the app, its cookies, or its storage, and it opens no window and navigates no
 * page but its own (a form submits in the frame, so a page's form handlers work). Its bootstrap (`@lemma/tools/html`)
 * carries the app's theme, then follows it; the frame takes the height the page reports (`frameHeight`), starting at
 * the one it took before, unless it fills its box; and it opens the web links the page hands it as the app opens links,
 * in the person's browser, and brings into view the places in the page it links to, each only for a click in it just
 * now: a page's script alone opens and moves nothing, and moves the view no further than the frame. Escape pressed in
 * it goes to `onEscape` (closing the page over the app), only while it has focus. It is named focusable (`tabindex`),
 * so a dialog keeping focus inside it (full screen) counts the page among its stops.
 *
 * Its page, `fill`, and `height` are read when it is first drawn: draw a new frame (a new `key`) for another page.
 */
export const makeHtmlFrame = (plugin: FrameHandle) => {
  const follow = followLook(plugin);
  return view<HtmlFrameProps>("HtmlFrame", (h, props, model) => {
    const now = latest(model, "props", props);
    const fixed = owned<Fixed>(model, "fixed", () => ({
      fill: props.fill === true,
      sizing: frameHeight(props.height),
      // Made once: a new `srcdoc` would load the page again, so theme changes go to it as messages.
      srcdoc: withHtmlBootstrap(props.html, htmlBootstrap(appThemeCss())),
      frame: undefined,
    }));
    const { fill, sizing } = fixed;
    const height = local(model, "height", sizing.height);
    /** The person just clicked in this frame: the click focused it and activated the app, which a page's script posting on its own, or a click elsewhere in the app a moment before, does not do both of. */
    const clicked = () => fixed.frame !== undefined && document.activeElement === fixed.frame && navigator.userActivation?.isActive !== false;
    /** Tells `onHeight` the height the frame has come to, once it is the page's own (`settled`) at a width it has. */
    const took = () => {
      const frame = fixed.frame;
      if (frame !== undefined && sizing.settled(performance.now()) && frame.clientWidth > 0) now().onHeight?.(frame.clientWidth, sizing.height);
    };
    const frame = h.iframe
      .class("html-frame", fill && "html-frame-fill")
      .attrs({ title: props.title, sandbox: "allow-scripts allow-forms", referrerpolicy: "no-referrer", tabindex: "0", srcdoc: fixed.srcdoc })
      .onMount(
        ref<HTMLIFrameElement>((element) => {
          fixed.frame = element;
          // A frame with no width (hidden, or not laid out) would recall the height of the narrowest width it was drawn at.
          const width = element.clientWidth;
          const known = fill || width === 0 ? undefined : now().known?.(width);
          if (known !== undefined) {
            const start = sizing.guess(known);
            // Written now as well, in the commit that drew the frame: the view draws the new height a task later, after
            // the frame has shown at the first guess.
            element.style.height = `${start}px`;
            set(height, start);
          }
          const unlisten = plugin.listen(window, "message", (event: MessageEvent) => {
            // Only this frame's page speaks for it: another frame's messages, or the app's own, are not its.
            if (event.source !== element.contentWindow) return;
            const data = event.data as { readonly type?: unknown; readonly height?: unknown; readonly href?: unknown; readonly top?: unknown } | null;
            if (data?.type === HtmlMessages.height && typeof data.height === "number") {
              if (fill) return;
              set(height, sizing.report(data.height, performance.now()));
              plugin.after(SETTLE_MS, took);
              if (sizing.shrinking)
                plugin.after(SHRINK_MS, () => {
                  set(height, sizing.settle(performance.now()));
                  plugin.after(SETTLE_MS, took);
                });
            } else if (data?.type === HtmlMessages.open && openable(data.href) && clicked()) window.open(data.href, "_blank", "noopener,noreferrer");
            // Within the frame: a place the page says is further off moves the view no further than the frame's end.
            else if (data?.type === HtmlMessages.reveal && typeof data.top === "number" && Number.isFinite(data.top) && clicked())
              now().onReveal?.(Math.min(Math.max(0, data.top), element.clientHeight));
            // Escape is no activation, so focus in the frame alone says the person pressed it there.
            else if (data?.type === HtmlMessages.escape && document.activeElement === element) now().onEscape?.();
          });
          const unfollow = follow(element);
          return () => {
            unfollow();
            unlisten();
            fixed.frame = undefined;
          };
        }),
      );
    return fill ? frame : frame.style({ height: `${get(height)}px` });
  });
};

/** A frame of its plugin's (`makeHtmlFrame`). */
export type HtmlFrame = ReturnType<typeof makeHtmlFrame>;
