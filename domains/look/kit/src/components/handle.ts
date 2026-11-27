import { pluginById } from "@lemma/web";
import type { WebPluginContext } from "@lemma/web";

/** What of a plugin's handle the kit's components use: `listen` for the page's events, `action` for their callbacks. */
export type KitHandle = Pick<WebPluginContext<unknown>, "action" | "listen">;

/**
 * A handle of no plugin's, for a default drawn while `look.kit` is off (a replacement falling back to
 * `api.defaults`): it listens to DOM targets itself and logs what an action throws. What it attaches, its component
 * removes, as it does with a plugin's.
 */
const unowned: KitHandle = {
  listen: (target, type, listener, options) => {
    if (!("addEventListener" in target)) {
      target.on(type, listener);
      return () => void target.off(type, listener);
    }
    target.addEventListener(type, listener, options);
    return () => target.removeEventListener(type, listener, options);
  },
  action:
    (name, fn) =>
    (...args) => {
      try {
        void Promise.resolve(fn(...args)).catch((error: unknown) => console.error(`look.kit: ${name} failed`, error));
      } catch (error) {
        console.error(`look.kit: ${name} failed`, error);
      }
    },
};

/**
 * The handle `api.defaults`' components use, looked up as each is used: the running `look.kit`'s, so what they start
 * is its, or one of no plugin's while it is off. The kit's own parts are made with its handle in its setup.
 */
export const pageHandle: KitHandle = {
  listen: (target, type, listener, options) => (pluginById("look.kit") ?? unowned).listen(target, type, listener, options),
  action:
    (name, fn) =>
    (...args) =>
      (pluginById("look.kit") ?? unowned).action(name, fn)(...args),
};
