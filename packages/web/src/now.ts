import { effect, get, onCleanup, ownState, set } from "./reactive.ts";
import type { Accessor } from "./reactive.ts";

/**
 * The time, kept current every `ms` while `active` holds (always, without it): for labels that count or age. `ms` may
 * be a function of atoms, so a clock can tick faster while there is more to see, as the sidebar's does while a turn
 * runs. The clock, and its state, end with the owner that made it (a plugin's setup, an instance's `owned` maker).
 */
export const createNow = (ms: number | (() => number), active: () => boolean = () => true): Accessor<number> => {
  const now = ownState(Date.now());
  const every = typeof ms === "number" ? () => ms : ms;
  effect(() => {
    if (!active()) return;
    set(now, Date.now());
    const timer = setInterval(() => set(now, Date.now()), every());
    onCleanup(() => clearInterval(timer));
  });
  return () => get(now);
};
