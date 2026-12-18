import assert from "node:assert/strict";
import type { Page } from "playwright";
import { startHost } from "./hosts.ts";
import { seedLongThread } from "./seed.ts";
import { boot, drawn } from "./shared.ts";

/** The long thread's turns: well past the 16 a thread is drawn whole up to. */
const TURNS = 120;
const LAST_LONG = "The end of the long thread.";
const LAST_SHORT = "The end of the short thread.";

/** Waits until the scroller has stayed put for ten frames (a smooth scroll ended), and gives its place. */
const still = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const scroller = document.querySelector(".chat-view .scroller")!;
        let last = -1;
        let same = 0;
        const frame = () => {
          same = scroller.scrollTop === last ? same + 1 : 0;
          last = scroller.scrollTop;
          if (same >= 10) resolve(last);
          else requestAnimationFrame(frame);
        };
        frame();
      }),
  );

/** What the transcript draws, and where the view is in it. `top` of a turn: px from the view's top. */
const state = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".chat-view .scroller")!;
    const view = scroller.getBoundingClientRect();
    const turns = [...document.querySelectorAll<HTMLElement>(".transcript > .turn")];
    return {
      scrollTop: scroller.scrollTop,
      gap: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
      keys: turns.map((turn) => turn.dataset.turn),
      spaces: [...document.querySelectorAll<HTMLElement>(".transcript > .transcript-space")].map((space) => space.offsetHeight),
      tops: Object.fromEntries(turns.map((turn) => [turn.dataset.turn, turn.getBoundingClientRect().top - view.top])),
    };
  });

const toEnd = async (page: Page) => {
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".chat-view .scroller")!;
    scroller.scrollTop = scroller.scrollHeight;
  });
  await still(page);
  await drawn(page);
};

/** The range of the find bar's current match: its text, its turn, and whether it is on screen. */
const currentMatch = (page: Page) =>
  page.evaluate(() => {
    const highlight = CSS.highlights.get("chat-find-current");
    const range = highlight === undefined ? undefined : ([...highlight][0] as Range | undefined);
    const box = range?.getBoundingClientRect();
    return {
      text: range?.toString(),
      turn: range?.startContainer.parentElement?.closest<HTMLElement>(".turn")?.dataset.turn,
      shown: box !== undefined && box.top > 0 && box.bottom < innerHeight,
      count: document.querySelector(".chat-find-count")?.textContent,
    };
  });

// 14: a long thread.
export const windowing = async (): Promise<string> => {
  const { page, expectNoErrors } = await boot(await startHost({ threads: false, prepare: async (home) => void (await seedLongThread(home, TURNS)) }));

  // 14. A long thread draws the turns near the view, the rest as space, and opens at its end.
  await page.click(".thread-open:has-text('Short thread')");
  await page.waitForSelector(`text=${LAST_SHORT}`);
  await page.click(".thread-open:has-text('Long thread')");
  await page.waitForSelector(`text=${LAST_LONG}`);
  await drawn(page);
  let now = await state(page);
  assert.ok(now.keys.length > 2 && now.keys.length < 40 && now.keys.at(-1) === `t${TURNS}`, `the long thread drew turns ${now.keys.join(", ")}`);
  assert.ok(now.spaces.length === 1 && now.spaces[0]! > 5_000, `the turns left out stand in as space of ${now.spaces.join(", ")}px`);
  assert.ok(now.gap < 30, `the long thread opened ${now.gap}px short of its end`);

  // Scrolling up, what shows stays in place as turns are drawn above it, and a turn is always at the view's top.
  for (let step = 0; step < 200; step++) {
    const moved = await page.evaluate(async () => {
      const scroller = document.querySelector<HTMLElement>(".chat-view .scroller")!;
      const view = scroller.getBoundingClientRect();
      const turns = [...document.querySelectorAll<HTMLElement>(".transcript > .turn")];
      const anchor = turns.find((turn) => turn.getBoundingClientRect().bottom > view.top + 300)!;
      const before = anchor.getBoundingClientRect().top;
      const from = scroller.scrollTop;
      scroller.scrollBy(0, -400);
      const by = from - scroller.scrollTop;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const top = scroller.getBoundingClientRect().top + 1;
      const at = document.elementFromPoint(view.left + view.width / 2, top + 40)?.closest(".turn, .transcript-space");
      return {
        by,
        shift: anchor.isConnected ? anchor.getBoundingClientRect().top - before - by : 0,
        blank: at?.classList.contains("transcript-space") === true,
        top: scroller.scrollTop,
      };
    });
    assert.ok(Math.abs(moved.shift) < 2, `scrolling up ${moved.by}px moved what shows by ${moved.shift}px more`);
    assert.ok(!moved.blank, `scrolling up to ${moved.top} left the view's top blank`);
    if (moved.top === 0) break;
  }
  now = await state(page);
  assert.equal(now.keys[0], "t1", "at the top, the first turn is not drawn");

  // The rail has a tick for every prompt, drawn or not; a tick goes to its turn, drawing it.
  await toEnd(page);
  const ticks = page.locator("nav[aria-label='Prompts'] button.prompt-tick");
  assert.equal(await ticks.count(), TURNS, "the rail does not have a tick per prompt");
  await ticks.nth(59).evaluate((tick: HTMLElement) => tick.click());
  await still(page);
  now = await state(page);
  assert.ok(now.tops.t60 !== undefined && Math.abs(now.tops.t60 - 8) < 2, `the 60th tick put turn 60 at ${now.tops.t60}px, not 8px down`);
  const located = await page.evaluate(() => document.querySelector(".prompt-tick[aria-current='location']")?.getAttribute("aria-label"));
  assert.ok(located?.startsWith(`Prompt 60 of ${TURNS}`), `the rail locates the reader at ${located}`);

  // Back in the history returns to the place in turn 60, drawing it first.
  await drawn(page);
  await page.click(".thread-open:has-text('Short thread')");
  await page.waitForSelector(`text=${LAST_SHORT}`);
  await page.goBack();
  await page.waitForSelector(".transcript > .turn[data-turn='t60']");
  await drawn(page);
  await drawn(page);
  now = await state(page);
  assert.ok(now.tops.t60 !== undefined && Math.abs(now.tops.t60 - 8) < 2, `back put turn 60 at ${now.tops.t60}px, not 8px down`);

  // The turn holding the focus stays drawn when the view goes elsewhere.
  const promptId = await page.evaluate(() => document.querySelector<HTMLElement>(".transcript > .turn[data-turn='t60'] .prompt")?.dataset.prompt);
  assert.ok(promptId !== undefined, "turn 60's prompt has no event id");
  await page.focus(".transcript > .turn[data-turn='t60'] .prompt-time");
  await toEnd(page);
  const focus = await page.evaluate(() => document.activeElement?.closest<HTMLElement>(".turn")?.dataset.turn);
  assert.equal(focus, "t60", "the turn holding the focus was not kept drawn");
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await drawn(page);
  now = await state(page);
  assert.ok(!now.keys.includes("t60"), "turn 60 stayed drawn once the focus left it");

  // A link to a prompt in a turn not drawn draws its turn and puts the prompt at the top.
  await page.evaluate((id) => void (location.hash = `#prompt-${id}`), promptId);
  await page.waitForSelector(".prompt[data-linked]");
  await drawn(page);
  const linked = await page.evaluate(() => {
    const prompt = document.querySelector<HTMLElement>(".prompt[data-linked]")!;
    return { id: prompt.dataset.prompt, top: prompt.getBoundingClientRect().top - document.querySelector(".chat-view .scroller")!.getBoundingClientRect().top };
  });
  assert.ok(linked.id === promptId && Math.abs(linked.top - 8) < 2, `the linked prompt ${linked.id} is ${linked.top}px down, not ${promptId} at 8px`);

  // Find counts the matches in every turn, drawn or not, and going to one draws its turn first.
  await toEnd(page);
  await page.keyboard.press("ControlOrMeta+f");
  await page.fill(".chat-find input", "Question 3");
  const expected = Array.from({ length: TURNS }, (_, n) => `Question ${n + 1}:`).filter((text) => text.includes("Question 3")).length;
  await page.waitForFunction((count) => document.querySelector(".chat-find-count")?.textContent === `1/${count}`, expected);
  await still(page);
  let match = await currentMatch(page);
  assert.ok(match.turn === "t3" && match.shown && match.text === "Question 3", `the first match is ${JSON.stringify(match)}`);
  await page.keyboard.press("Enter");
  await page.waitForFunction((count) => document.querySelector(".chat-find-count")?.textContent === `2/${count}`, expected);
  await still(page);
  await drawn(page);
  match = await currentMatch(page);
  assert.ok(match.turn === "t30" && match.shown, `the next match is ${JSON.stringify(match)}`);
  await page.keyboard.press("Escape");

  // A turn streaming at the end keeps the view there.
  await toEnd(page);
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".chat-view .scroller")!;
    const gaps: number[] = [];
    Object.assign(globalThis, { gaps });
    const frame = () => {
      gaps.push(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await page.fill(".composer-dock textarea", "Show me the packages at length");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".send.stop", { timeout: 30_000 });
  await page.waitForSelector(".send.stop", { state: "detached", timeout: 60_000 });
  await drawn(page);
  const gaps = await page.evaluate(() => (globalThis as unknown as { gaps: number[] }).gaps);
  // A frame read before the resize that keeps the end in view is heard in it.
  const away = gaps.filter((gap) => gap > 40);
  assert.ok(gaps.length > 10 && away.length <= 3, `streaming left the end in ${away.length} of ${gaps.length} frames, by ${away.join(", ")}px`);
  assert.ok((await state(page)).gap < 30, "the streamed answer did not end in view");

  expectNoErrors("in a long thread");
  return "a long thread draws the turns near the view and keeps what shows in place as it scrolls; its rail, places in the history, links to prompts, focus, find, and streaming reach the turns it leaves out";
};
