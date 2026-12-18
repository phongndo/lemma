import { formatKeys, withKeys } from "@lemma/web/keys";
import { shownKeysOf, Actions } from "@lemma/actions";
import { attentionOf, badgesOf, errorCount, filterGroups } from "./settings.ts";
import { Groups, SectionHead, groupsOf } from "./groups.ts";
import type { Asked, Group, Section } from "./groups.ts";
import { failItem, itemsWhere, Layout, SidebarFooter, SidebarRegion } from "@lemma/frame";
import { NewThreadRoute } from "@lemma/sessions";
import { SectionIds, Settings, SETTINGS_CONTRACT, SettingsGroups, SettingsMenu, SettingsRoute, SettingsSections } from "@lemma/settings";
import { PromptCommands } from "@lemma/threads";
import {
  Contained,
  currentOwner,
  defineWebPlugin,
  effect,
  memo,
  onCleanup,
  Pages,
  ref,
  root,
  Router,
  runWithOwner,
  ownSignal,
  Slots,
  untrack,
  view,
  watch,
  WebPlugins,
} from "@lemma/web";
import type { Content, LiveH } from "@lemma/web";
import { ArrowLeftIcon, GearIcon, Icon, Popover, SearchIcon, SidebarIcon, XIcon, iconView } from "@lemma/look";
import styles from "./settings.css?inline";

/**
 * Settings: `/settings/<section>`, a page whose sections take the sidebar
 * region while it shows, with the section's own state in the search
 * (`?plugin=agent&tab=faults`). Plugins add
 * sections and the entries in them; the search runs across every section,
 * and clearing it returns to the section being browsed. Closing returns to
 * where settings were opened from.
 */
export default defineWebPlugin({
  id: "settings.page",
  implements: [SETTINGS_CONTRACT],
  styles,
  routes: [SettingsRoute],
  requires: {
    slots: Slots,
    router: Router,
    webPlugins: WebPlugins,
    layout: Layout,
  },
  provides: { settings: Settings },
  setup: ({ slots, router, webPlugins, layout }) => {
    // What the page's elements start as they are placed is the plugin's: it ends with it, and a throw in it is its fault.
    const plugin = currentOwner();
    const [focus, setFocus] = ownSignal<(() => void) | undefined>(undefined);
    /** Focuses the first control in the search's results, while the page shows; false when it has none. */
    const [toResults, setToResults] = ownSignal<(() => boolean) | undefined>(undefined);
    /** Focuses the section's own search, else its first control, while the page shows. */
    const [toSection, setToSection] = ownSignal<(() => void) | undefined>(undefined);
    const here = () => router.matchOf(SettingsRoute);
    const section = memo(() => {
      const found = here();
      return found === undefined ? undefined : (found.params.section ?? SectionIds.general);
    });
    const params = memo(() => here()?.search ?? {}, {
      equals: (a, b) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => b[key] === value),
    });
    /** Each section's state as last left, so opening it again returns there. */
    const left = new Map<string, Readonly<Record<string, string>>>();
    effect(() => {
      const open = section();
      if (open !== undefined) left.set(open, params());
    });
    /**
     * The last place outside settings: where closing them returns. Each
     * settings entry keeps it with itself, so a reload, or back and forward
     * into settings, still knows the way out.
     */
    type Outside = { readonly href: string; readonly index: number };
    let outside: Outside | undefined;
    const way = () => router.entry<Outside>("settings.return");
    effect(() => {
      const location = router.location();
      if (section() === undefined) outside = { href: location.href, index: location.index };
      // After a reload into settings only the entry knows the way out; the entries opened next keep it too.
      else if (outside === undefined) outside = way().get();
      else if (way().get() === undefined) way().set(outside);
    });

    const open = (next: string | undefined, nextParams?: Readonly<Record<string, string>>) => {
      setQuery("");
      if (next !== undefined) {
        router.navigate(SettingsRoute, { section: next }, { search: nextParams ?? left.get(next) ?? {} });
        return;
      }
      if (section() === undefined) return;
      const at = router.location().index;
      const back = way().get() ?? outside;
      // Back through the settings pages to the entry they were opened from, when it is still behind them; else go there anew.
      if (back !== undefined && back.index < at) router.go(back.index - at);
      else if (back !== undefined) router.navigate(back.href);
      else router.navigate(NewThreadRoute, {});
    };
    const setParams = (patch: Readonly<Record<string, string | undefined>>) => {
      const open = section();
      if (open === undefined) return;
      const next: Record<string, string> = { ...params() };
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) delete next[key];
        else next[key] = value;
      }
      router.navigate(SettingsRoute, { section: open }, { search: next, replace: true });
    };

    /** One of its actions' bindings, as the user has it. */
    const keysOf = (id: string) => shownKeysOf(slots, webPlugins.list(), id);
    const [query, setQuery] = ownSignal("");
    const searching = () => query().trim() !== "";
    const sections = () => slots.list(SettingsSections);
    const current = (): Section | undefined => sections().find((candidate) => candidate.id === section()) ?? sections()[0];
    // Each group's entries in a memo of its own, for as long as the group is there: a search, or another group's change,
    // asks it nothing, so its rows stay drawn (`SettingsGroup.entries`).
    // Each memo has a root of its own, which ends as its group leaves, or with the plugin.
    const askedOf = new Map<Group, { readonly asked: Asked; readonly dispose: () => void }>();
    const asked = memo((): readonly Asked[] => {
      const list = slots.list(SettingsGroups);
      const there = new Set(list);
      for (const [group, made] of askedOf) {
        if (there.has(group)) continue;
        made.dispose();
        askedOf.delete(group);
      }
      return list.map((group) => {
        let made = askedOf.get(group);
        if (made === undefined) {
          made = untrack(() =>
            root((dispose) => ({
              asked: { group, entries: memo(() => group.entries()) },
              dispose,
            })),
          );
          askedOf.set(group, made);
        }
        return made.asked;
      });
    });
    const groups = memo(() => {
      const shown = section() === undefined ? undefined : current();
      return shown === undefined ? [] : groupsOf(asked(), shown.id);
    });
    const results = memo(() =>
      searching()
        ? sections()
            .map((found) => ({
              section: found,
              groups: filterGroups(groupsOf(asked(), found.id), query()),
            }))
            .filter((found) => found.groups.length > 0)
        : [],
    );
    const count = (id: string) =>
      results()
        .find((found) => found.section.id === id)
        ?.groups.reduce((sum, group) => sum + group.entries.length, 0) ?? 0;

    /** The search field's own: focus as the nav opens and as the person asks, Escape, and the way on to the results. */
    const attachSearch = (search: HTMLInputElement) => {
      const previous = document.activeElement as HTMLElement | null;
      // Opened at General, the search takes focus; opened at another section (a way straight to it, as the composer's
      // Connect is), that section's first control does, as it does while the search is out of sight in a closed drawer:
      // once its page is drawn, which may be after this.
      let opening = true;
      if (section() === SectionIds.general && !layout.sidebarHidden()) {
        opening = false;
        queueMicrotask(() => search.focus());
      }
      const dispose = runWithOwner(plugin, () =>
        root((dispose) => {
          effect(() => {
            const to = toSection();
            if (!opening || to === undefined) return;
            opening = false;
            queueMicrotask(to);
          });
          return dispose;
        }),
      );
      setFocus(() => () => {
        // In a closed drawer, the drawer opens first (for a while: a collapsed sidebar is the person's to bring back).
        if (search.closest("[inert]") !== null) layout.toggleSidebar();
        queueMicrotask(() => {
          search.focus();
          search.select();
        });
      });
      const keydown = (event: KeyboardEvent) => {
        if (event.key === "Escape" && query() !== "") {
          event.preventDefault();
          event.stopPropagation();
          setQuery("");
        }
        // Enter or Down goes on to the results, as a list being searched does.
        if ((event.key === "Enter" || event.key === "ArrowDown") && searching() && toResults()?.()) event.preventDefault();
      };
      search.addEventListener("keydown", keydown);
      return () => {
        search.removeEventListener("keydown", keydown);
        dispose();
        setFocus(undefined);
        previous?.focus?.();
      };
    };

    /** The sections, in the sidebar's place: the shell sizes, resizes, and collapses it as it does the threads. */
    const Nav = view<{ readonly onPick: () => void }>("SettingsNav", (h, props) => {
      const go = (id: string | undefined) => {
        open(id);
        props.onPick();
        return undefined;
      };
      return h.nav
        .class("settings-nav")
        .attr("aria-label", "Settings sections")
        .children(
          h.label.class("search-box").children(
            SearchIcon(h),
            h.input
              .attrs({
                type: "search",
                placeholder: "Search settings",
                "aria-label": "Search settings",
                autocomplete: "off",
                spellcheck: "false",
              })
              .prop("value", query())
              .on("input", ({ value }) => (setQuery(value), undefined))
              .onMount(ref(attachSearch)),
            query() === "" ? h.span.class("search-key").attr("data-tip", "Press / to search").children("/") : null,
            query() !== ""
              ? h.button
                  .class("icon-button search-clear")
                  .attr("aria-label", "Clear search")
                  .on("click", () => (setQuery(""), undefined))
                  .children(XIcon(h))
              : null,
          ),
          sections().map((item) => {
            const active = !searching() && current()?.id === item.id;
            const badge = searching() ? undefined : item.badge?.();
            return h.button
              .key(item.id)
              .class("settings-nav-item", active && "active", searching() && count(item.id) === 0 && "dim")
              .attr("aria-current", active ? "page" : undefined)
              .on("click", () => go(item.id))
              .children(
                Contained(h, {
                  slot: SettingsSections,
                  item,
                  component: item.icon,
                }),
                h.span.class("settings-nav-label").children(item.title),
                searching() && count(item.id) > 0 ? h.span.class("settings-nav-count").children(String(count(item.id))) : null,
                badge ? h.span.class("settings-nav-count", item.badgeTone !== "info" && "err").children(badge) : null,
              );
          }),
          h.span.class("spacer"),
          h.button
            .class("settings-nav-item")
            .attr("data-tip", withKeys("Back to chats", keysOf("settings.close")))
            .on("click", () => go(undefined))
            .children(ArrowLeftIcon(h), h.span.class("settings-nav-label").children("Back")),
        );
    });
    const opened = memo(() => section() !== undefined);
    effect(() => {
      if (opened())
        onCleanup(
          untrack(() =>
            slots.add(SidebarRegion, {
              id: "settings",
              order: -10,
              component: Nav,
            }),
          ),
        );
    });

    /** What Tab stops at, less what is turned off or not shown, faded out included (a row's tools, shown on hover). */
    const controls = (within: HTMLElement, selector: string) =>
      [...within.querySelectorAll<HTMLElement>(selector)].filter(
        (control) =>
          !control.matches(':disabled, [tabindex="-1"], [aria-disabled="true"]') &&
          control.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
          }),
      );
    const tabStop = "button, input, select, textarea, a[href], [tabindex]";

    /** The page's own: its scroll back to the top on a new section or search, and the ways focus goes into it. */
    const attachPage = (main: HTMLDivElement) => {
      const dispose = runWithOwner(plugin, () =>
        root((dispose) => {
          watch(
            () => [section(), searching()],
            () => main.scrollTo({ top: 0 }),
            { defer: true },
          );
          return dispose;
        }),
      );
      // The first result's first control, else its section's link.
      setToResults(() => () => {
        const first = controls(main, `.settings-result .settings-rows :is(${tabStop})`)[0] ?? controls(main, ".settings-result-title")[0];
        first?.focus();
        return first !== undefined;
      });
      setToSection(() => () => {
        const content = main.querySelector<HTMLElement>(".settings-content") ?? main;
        (controls(content, 'input[type="search"]')[0] ?? controls(content, tabStop)[0])?.focus();
      });
      return () => {
        dispose();
        setToResults(undefined);
        setToSection(undefined);
      };
    };

    /** A section being browsed: its head, its intro, then its body, else its groups, else what it shows empty. */
    const browsed = (h: LiveH, shown: Section): Content =>
      [
        SectionHead(h, shown),
        shown.intro === undefined
          ? null
          : Contained(h, {
              slot: SettingsSections,
              item: shown,
              component: shown.intro,
            }),
        shown.body !== undefined
          ? Contained(h, {
              slot: SettingsSections,
              item: shown,
              component: shown.body,
            })
          : groups().some((group) => group.entries.length > 0)
            ? Groups(h, groups())
            : shown.empty === undefined
              ? null
              : Contained(h, {
                  slot: SettingsSections,
                  item: shown,
                  component: shown.empty,
                }),
      ].flat() as Content;

    const Page = view("SettingsPage", (h) => {
      const shown = current();
      return h.div
        .class("settings")
        .attrs({ role: "region", "aria-label": "Settings" })
        .onMount(ref(attachPage))
        .children(
          h.header.class("settings-head").children(
            h.button
              .class("icon-button")
              .attrs({
                "aria-label": "Toggle sidebar",
                "data-tip": withKeys("Toggle sidebar", keysOf("shell.toggle-sidebar")),
                "data-sidebar-toggle": "",
              })
              .on("click", () => (layout.toggleSidebar(), undefined))
              .children(SidebarIcon(h)),
            h.span.class("muted").children("Settings"),
            h.span.class("settings-crumb-sep").children("/"),
            h.span.class("settings-crumb").children(searching() ? "Search" : (shown?.title ?? null)),
            h.span.class("spacer"),
            h.button
              .class("icon-button")
              .attrs({
                "aria-label": "Close settings",
                "data-tip": withKeys("Close", keysOf("settings.close")),
              })
              .on("click", () => (open(undefined), undefined))
              .children(XIcon(h)),
          ),
          h.div.class("settings-content", !searching() && shown?.body !== undefined && "wide").children(
            searching()
              ? results().length > 0
                ? results().map((found) =>
                    h.section
                      .key(found.section.id)
                      .class("settings-result")
                      .children(
                        h.button
                          .class("settings-result-title")
                          .attr("data-tip", `Open ${found.section.title}`)
                          .on("click", () => (open(found.section.id), undefined))
                          .children(
                            Contained(h, {
                              slot: SettingsSections,
                              item: found.section,
                              component: found.section.icon,
                            }),
                            found.section.title,
                          ),
                        Groups(h, found.groups),
                      ),
                  )
                : h.p.class("settings-empty").children(`No settings match “${query().trim()}”`)
              : shown === undefined
                ? null
                : browsed(h, shown),
          ),
        );
    });
    slots.add(SettingsSections, {
      id: SectionIds.general,
      order: 0,
      title: "General",
      icon: iconView("sliders"),
    });
    slots.add(Pages, { id: "settings", route: SettingsRoute, component: Page });
    slots.add(Actions, {
      id: "settings.open",
      order: 8,
      title: "Open settings",
      category: "Settings",
      keywords: ["preferences", "theme", "appearance", "general"],
      icon: iconView("gear"),
      keys: "mod+,",
      when: () => section() === undefined,
      run: () => open("general"),
    });
    // The sidebar's foot: the way to settings, counting the error badges (news, an `info` badge, is only a dot), and
    // opening at the first section with a badge, errors first. While a plugin adds to its menu (`SettingsMenu`), it
    // opens that menu instead, with a row for each section in error, then Settings.
    const badges = memo(() => badgesOf(slots.list(SettingsSections)));
    const errors = () => badges().filter((badge) => badge.tone === "error");
    const openKeys = () => shownKeysOf(slots, webPlugins.list(), "settings.open");
    const toggle = () => {
      if (section() !== undefined) open(undefined);
      else open(badges()[0]?.section.id ?? SectionIds.general);
    };
    // Another plugin's items: one whose `when` or face's `label` throws is its fault and leaves, and the button stays.
    const menu = () => itemsWhere(slots, SettingsMenu, (item) => item.when?.() ?? true);
    const face = () => menu().find((item) => item.face !== undefined);
    const name = () => {
      const item = face();
      if (item === undefined) return "Settings";
      try {
        return `${item.face!.label()} · Settings`;
      } catch (error) {
        failItem(slots, SettingsMenu, item, error);
        return "Settings";
      }
    };
    const named = (name: string) => [name, ...badges().map((badge) => `${badge.section.title}: ${badge.text}`)].join(" · ");
    const Badge = (h: LiveH) =>
      errors().length > 0 ? h.span.class("count-badge").children(String(errorCount(badges()))) : badges().length > 0 ? h.span.class("badge-dot") : null;
    const Footer = view<{ readonly onPick: () => void }>("SettingsButton", (h, props) => {
      if (menu().length === 0) {
        return h.button
          .class("icon-button with-badge", section() !== undefined && "active")
          .attrs({
            "aria-label": "Settings",
            "aria-pressed": String(section() !== undefined),
            "data-tip": withKeys(named("Settings"), openKeys()),
          })
          .on("click", () => {
            toggle();
            props.onPick();
            return undefined;
          })
          .children(GearIcon(h), Badge(h));
      }
      const item = face();
      const title = name();
      return Popover(h, {
        label: title,
        tip: named(title),
        triggerClass: `icon-button with-badge settings-trigger${section() === undefined ? "" : " active"}`,
        menuClass: "settings-menu",
        placement: "top-start",
        // Keyed apart from the menu's gear, which the popover draws beside it.
        trigger: [
          item === undefined
            ? Icon(h, { name: "gear" }, { key: "trigger-gear" })
            : Contained(h, {
                slot: SettingsMenu,
                item,
                component: item.face!.icon,
              }),
          Badge(h),
        ],
        children: (h, close) => {
          const keys = openKeys();
          return [
            ...menu().flatMap((item, index) => [
              index > 0 ? h.div.key(`sep-${item.id}`).class("menu-sep").attr("role", "separator") : null,
              Contained(h, {
                slot: SettingsMenu,
                item,
                component: item.component,
                props: { close },
              }),
            ]),
            h.div.key("sep-settings").class("menu-sep").attr("role", "separator"),
            // What the count on the button stands for, each a way to its section.
            ...errors().map((badge) =>
              h.button
                .key(`attention-${badge.section.id}`)
                .class("menu-item")
                .attr("role", "menuitem")
                .on("click", () => {
                  close();
                  open(badge.section.id);
                  props.onPick();
                  return undefined;
                })
                .children(
                  Contained(h, {
                    slot: SettingsSections,
                    item: badge.section,
                    component: badge.section.icon,
                  }),
                  h.span.class("menu-label").children(badge.section.title),
                  h.span.class("menu-hint settings-menu-attention").children(attentionOf(badge.text)),
                ),
            ),
            h.button
              .key("settings")
              .class("menu-item")
              .attr("role", "menuitem")
              .on("click", () => {
                close();
                toggle();
                props.onPick();
                return undefined;
              })
              .children(GearIcon(h), h.span.class("menu-label").children("Settings"), keys ? h.span.class("menu-hint").children(formatKeys(keys)) : null),
          ];
        },
      });
    });
    slots.add(SidebarFooter, { id: "settings", component: Footer });
    slots.add(PromptCommands, {
      id: "settings",
      order: 40,
      description: "Open settings, or one of its sections",
      icon: iconView("gear"),
      args: [
        {
          name: "section",
          optional: true,
          rest: true,
          values: () => slots.list(SettingsSections).map((found) => ({ value: found.id, detail: found.title })),
        },
      ],
      // By the whole text, so a title with spaces (`Archived threads`) names its section too.
      run: ({ text }) => {
        const wanted = text;
        if (wanted === "") return open(SectionIds.general);
        const found = slots.list(SettingsSections).find((candidate) => candidate.id === wanted || candidate.title.toLowerCase() === wanted.toLowerCase());
        if (found === undefined) throw new Error(`No settings section “${wanted}”`);
        open(found.id);
      },
    });
    slots.add(Actions, {
      id: "settings.close",
      title: "Close settings",
      category: "Settings",
      icon: iconView("arrow-left"),
      keys: ["escape", "mod+,"],
      whileTyping: true,
      order: -10,
      when: () => section() !== undefined,
      run: () => open(undefined),
    });
    slots.add(Actions, {
      id: "settings.search",
      title: "Search settings",
      hidden: true,
      keys: "/",
      order: -10,
      when: () => section() !== undefined && focus() !== undefined,
      run: () => focus()?.(),
    });
    return { settings: { section, open, params, setParams } };
  },
});
