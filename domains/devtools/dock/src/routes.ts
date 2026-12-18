import type { RouterService, SlotItem, SlotsService } from "@lemma/web";
import type { DevtoolsPanel, DevtoolsService } from "@lemma/devtools/web";
import type { PanelOf } from "./lazy.ts";

/** The router's panels: why an address shows what it does, who shows each route, and what navigation did. */
export const routePanels = (panelOf: PanelOf, router: RouterService, slots: SlotsService, devtools: DevtoolsService): readonly SlotItem<DevtoolsPanel>[] => [
  {
    id: "devtools.routes",
    order: 0,
    title: "Routes",
    component: panelOf("Routes", { router, slots, devtools }),
    snapshot: () => router.inspect(),
  },
  {
    id: "devtools.navigation",
    order: 10,
    title: "Navigation",
    component: panelOf("Navigation", { router }),
    snapshot: () => ({ journal: router.journal(), entryStates: router.entryStates() }),
  },
];
