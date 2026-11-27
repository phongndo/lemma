import { RUNTIME_LABEL, capabilityName, pluginWiring } from "@lemma/contracts";
import type { PluginStatus } from "@lemma/contracts";
import type { Content, LiveH } from "@lemma/web";
import { plural } from "@lemma/web/format";
import { links, pluginLink } from "./inspector.ts";
import type { Inspector } from "./inspector.ts";
import type { PluginKind } from "./plugins.ts";

/** One of the five shapes a plugin meets the others in: its list, or what it says when the plugin has none. */
const wiringSection = (h: LiveH, title: string, shown: boolean, none: string, items: readonly Content[]) =>
  h.section(h.h3(title), shown ? h.ul(...items) : h.p.class("muted small").children(none));

/**
 * How a plugin meets the others, in the five shapes every domain's contract offers: what it adds to registries and
 * slots, the hooks it intercepts, the events it observes, the capabilities it calls, and what it serves (capabilities,
 * and channels to clients).
 */
export const wiring = (h: LiveH, inspector: Inspector, kind: PluginKind, plugin: PluginStatus): Content => {
  const service = inspector.services[kind];
  const wired = pluginWiring(service.list(), plugin, service.runtime());
  return h.div.class("inspector-wiring").children(
    wiringSection(
      h,
      "Adds",
      wired.adds.length > 0,
      "Nothing to a registry or slot.",
      wired.adds.map((registry) =>
        h.li(
          h.span.class("capability").children(registry.name),
          h.span.class("muted").children(` ${registry.keys?.join(", ") ?? plural(registry.items, "item")}`),
        ),
      ),
    ),
    wiringSection(h, "Intercepts", wired.hooks.length > 0 || wired.parts.length > 0, "No hook or part.", [
      ...wired.parts.map((part) =>
        h.li(
          h.span.class("capability").children(part.name),
          h.span.class("muted").children(` draws it: ${part.keys?.join(", ") ?? plural(part.items, "item")}`),
        ),
      ),
      ...wired.hooks.map((hook) =>
        h.li(
          h.span.class("capability").children(hook.name),
          h.span
            .class("muted")
            .children(
              " ",
              hook.phase === undefined ? "" : `${hook.phase} · `,
              `order ${hook.order} · `,
              hook.of > 1 ? `${hook.position} of ${hook.of}` : "only handler",
            ),
        ),
      ),
    ]),
    wiringSection(
      h,
      "Observes",
      wired.observes.length > 0,
      "No event.",
      wired.observes.map((event) => h.li.class("capability").children(event)),
    ),
    wiringSection(
      h,
      "Calls",
      wired.calls.length > 0,
      "No capability.",
      wired.calls.map((call) => {
        const provider = call.providers[0];
        return h.li(
          h.span.class("capability").attr("data-tip", call.key).children(capabilityName(call.key)),
          h.span.class("muted").children(" from "),
          provider === undefined
            ? h.span.class("muted").children(call.runtime ? RUNTIME_LABEL[kind] : "no plugin")
            : pluginLink(h, inspector, kind, provider.id),
        );
      }),
    ),
    wiringSection(h, "Serves", wired.serves.length > 0 || wired.channels.length > 0, "Nothing; other plugins do not call it.", [
      ...wired.serves.map((serve) =>
        h.li(
          h.span.class("capability").attr("data-tip", serve.key).children(capabilityName(serve.key)),
          h.span.class("muted").children(" used by "),
          links(h, inspector, kind, serve.users, "no plugin"),
        ),
      ),
      wired.channels.length > 0 ? h.li(h.span.class("capability").children("channels"), h.span.class("muted").children(` ${wired.channels.join(", ")}`)) : null,
    ]),
  );
};
