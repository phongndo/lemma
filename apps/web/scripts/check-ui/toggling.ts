import assert from "node:assert/strict";
import type { Slot } from "@lemma/web";
import { domainPlugins } from "../../../../scripts/plugins.ts";
import { startHost } from "./hosts.ts";
import { boot, expose, settled, switchTo } from "./shared.ts";
import type { Api, Contracts } from "./shared.ts";

/** A user's folder plugin with a stylesheet (`lemma.styles`), which applies while the plugin runs. */
const tinted: Record<string, string> = {
  "tint/package.json": JSON.stringify({ name: "tint", type: "module", lemma: { web: "./web.js", styles: ["./tint.css"] } }),
  "tint/web.js": 'export default ({ defineWebPlugin }) => defineWebPlugin({ id: "tint", api: 6, setup: () => {} });\n',
  "tint/tint.css": ":root { --tint: 1; }\n",
};
/** A user's folder plugin that needs the threads (`threads.client`), which its row requires (`requiredKeep`). */
const keep: Record<string, string> = {
  "keep/package.json": JSON.stringify({ name: "keep", type: "module", lemma: { web: "./web.js" } }),
  "keep/web.js":
    'export default ({ defineWebPlugin, contracts: { Threads } }) => defineWebPlugin({ id: "keep", api: 6, requires: { threads: Threads }, setup: () => {} });\n',
};

// 1–3: booting, the parts, and every plugin off and on.
export const toggling = async (): Promise<string> => {
  // 1. The app boots without errors.
  const host = await startHost({ files: tinted });
  const { page, warnings, expectNoErrors } = await boot(host);

  // 2. Every declared part has a provider.
  const unfilled: string[] = await page.evaluate(async () => {
    const contracts: Record<string, { readonly name?: unknown } | undefined> = (await import("/src/ui/api.ts" as string)).api.contracts;
    const slots = window.lemma.slots();
    return Object.values(contracts)
      .filter((value): value is Slot<unknown> => typeof value?.name === "string" && value.name.startsWith("part."))
      .filter((part) => slots.first(part) === undefined)
      .map((part) => part.name);
  });
  assert.deepEqual(unfilled, [], "parts nothing provides");

  // 3. Every plugin turns off and on, the way the Plugins page switches it; a locked one (pinned, or needed by one) stays on.
  const plugins: { id: string; locked: boolean; source: string }[] = await page.evaluate(() =>
    window.lemma.plugins.list().map((plugin) => ({ id: plugin.id, locked: plugin.locked !== undefined, source: plugin.source })),
  );
  // The bundled list holds the web half of every plugin in domains/, under the id its folder names.
  assert.deepEqual(
    plugins
      .filter((plugin) => plugin.source === "bundled")
      .map((plugin) => plugin.id)
      .sort(),
    [...domainPlugins()]
      .filter(([, plugin]) => plugin.web !== undefined)
      .map(([id]) => id)
      .sort(),
    "the bundled web halves are not those the domains' manifests list (src/bundled.ts, scripts/plugins.ts)",
  );
  // The host's plugins are the host halves they list: it bundles every one.
  const hostPlugins: string[] = await page.evaluate(async () => {
    const { HostPlugins } = (await import("/src/ui/api.ts" as string)).api.contracts as Contracts;
    const host = (await window.lemma.service(HostPlugins))!;
    await host.refresh();
    return host.list().map((plugin) => plugin.id);
  });
  assert.deepEqual(
    [...hostPlugins].sort(),
    [...domainPlugins()]
      .filter(([, plugin]) => plugin.host !== undefined)
      .map(([id]) => id)
      .sort(),
    "the host's plugins are not the host halves the domains' manifests list (packages/host/src/bundled.ts, scripts/plugins.ts)",
  );
  const toggled: string[] = [];
  const locked: string[] = [];
  assert.ok(
    plugins.some((plugin) => plugin.id === "tint"),
    "the user's folder plugin is not listed",
  );
  for (const { id, locked: isLocked } of plugins) {
    // What it styles with: what it draws (`styles`), and the files a folder plugin names (`lemma.styles`), linked.
    const stylesheets = () =>
      page.evaluate(
        (plugin) =>
          document.head.querySelectorAll(`style[data-plugin="${plugin}"]`).length +
          [...document.head.querySelectorAll<HTMLLinkElement>("link[data-lemma-ui]")].filter((link) => new URL(link.href).pathname.includes(`/${plugin}/`))
            .length,
        id,
      );
    const styled = await stylesheets();
    if (id === "tint") assert.equal(styled, 1, "the folder plugin's stylesheet is not linked");
    const stateOff = await switchTo(page, id, false);
    await settled(page);
    expectNoErrors(`turning ${id} off`);
    if (isLocked) {
      assert.equal(stateOff, "active", `${id} is locked but turned off`);
      locked.push(id);
    } else {
      assert.notEqual(stateOff, "active", `${id} did not turn off`);
      // Its styles leave with it, so nothing it drew styles a replacement.
      assert.equal(await stylesheets(), 0, `${id} left its stylesheet behind`);
    }
    await switchTo(page, id, true);
    // A web half whose host half the host is starting again waits for it: back on is once it runs.
    await page
      .waitForFunction((id) => window.lemma.plugins.list().find((plugin) => plugin.id === id)?.state === "active", id, { timeout: 10_000 })
      .catch(() => assert.fail(`${id} did not come back on`));
    await settled(page);
    expectNoErrors(`turning ${id} back on`);
    assert.equal(await stylesheets(), styled, `${id} came back with ${await stylesheets()} stylesheets, not ${styled}`);
    toggled.push(id);
  }
  // Turning a plugin off or on answers with what that did, though another apply may land its row first: the host's
  // `web-changed`, or its host half stopping (`hostHalves`). One with a web half only, and one with both.
  for (const id of ["tint", "agent.titles"]) {
    const results = await page.evaluate(async (id) => {
      const plugins = window.lemma.plugins;
      const plugin = () => plugins.list().find((candidate) => candidate.id === id)!;
      const off = await plugins.setEnabled(plugin(), false);
      const on = await plugins.setEnabled(plugin(), true);
      return { off, on };
    }, id);
    assert.deepEqual([results.off.stopped, results.on.started], [[id], [id]], `turning ${id} off and on said ${JSON.stringify(results)}`);
  }
  const off = await page.evaluate(() =>
    window.lemma.plugins
      .list()
      .filter((plugin) => plugin.state !== "active")
      .map((plugin) => plugin.id),
  );
  assert.deepEqual(off, [], "plugins not back on after the round trip");
  // Only the pinned plugins and what they need stay on; the runtime is the app's, with no row to switch.
  assert.deepEqual([...locked].sort(), ["frame.pages", "frame.shell", "settings.page", "settings.plugins"], "the plugins kept on");
  const runtimeRows = plugins.filter(({ id }) => ["client", "app", "slots", "router", "notify", "host-plugins", "interactions"].includes(id));
  assert.deepEqual(runtimeRows, [], "the runtime has rows among the plugins");
  // Turning a plugin off takes what needs it along, as the Plugins page shows: nothing to warn about.
  assert.deepEqual(
    warnings.filter((warning) => warning.includes("is not loaded")),
    [],
    "turning plugins off warned about the plugins that need them",
  );

  // The Plugins page needs no plugin that can be turned off: a line of its summary leaves with the plugin that adds it
  // (the turns running, with threads), and its pieces work without kit, from the page itself.
  await page.evaluate(async () => {
    const { Settings } = (await import("/src/ui/api.ts" as string)).api.contracts as Contracts;
    (await window.lemma.service(Settings))!.open("plugins");
  });
  const running = page.locator(".host-facts dt:text-is('Running')");
  await running.waitFor({ timeout: 5_000 }).catch(() => assert.fail("the Plugins page does not show the turns running"));
  assert.notEqual(await switchTo(page, "threads.client", false), "active", "threads.client did not turn off");
  await running.waitFor({ state: "detached", timeout: 5_000 }).catch(() => assert.fail("the turns running outlived threads"));
  await switchTo(page, "threads.client", true);
  await running.waitFor({ timeout: 5_000 }).catch(() => assert.fail("the turns running did not return with threads"));
  // Domains start folded: kit's row shows once its domain is open.
  const domainRow = (domain: string) => page.locator(`.inspector-table [role=rowgroup][aria-label='${domain}'] .inspector-domain`);
  await domainRow("look").click();
  const kit = page.locator(".inspector-row[data-key='web:look.kit']");
  const kitState = () => page.evaluate(() => window.lemma.plugins.list().find((plugin) => plugin.id === "look.kit")!.state);
  // A web half can neither change a bundled part's fallback nor give its own part one: its `definePart` takes none.
  const fallbacks = await page.evaluate(async () => {
    const { api } = (await import("/src/ui/api.ts" as string)) as { readonly api: Api };
    const { fallbackOf, TogglePart } = api.contracts;
    const declared = fallbackOf(TogglePart);
    const mine = () => "a web half's";
    // @ts-expect-error: a web half's `definePart` takes no fallback, which these pass.
    return { kept: fallbackOf(api.definePart("toggle", mine)) === declared, own: fallbackOf(api.definePart("check.own", mine)) === undefined };
  });
  assert.deepEqual(fallbacks, { kept: true, own: true }, "a web half set a part's fallback");
  await kit.locator("[role=switch]").click();
  await kit
    .locator("input[type=checkbox]")
    .waitFor({ timeout: 5_000 })
    .catch(() => assert.fail("with kit off, the Plugins page has no switch to turn it back on"));
  assert.notEqual(await kitState(), "active", "kit did not turn off from its switch");
  // With kit off, the parts the page draws are their plain fallbacks: its search filters, a plugin's settings form
  // refuses what is not of a field's type and saves what is, and its icons still mark their buttons.
  const filter = page.locator("input[type=search][aria-label='Filter plugins']");
  await filter.waitFor({ timeout: 5_000 }).catch(() => assert.fail("with kit off, the Plugins page has no search field"));
  await filter.fill("agent.loop");
  const agent = page.locator(".inspector-row[data-key='host:agent.loop']");
  await kit.waitFor({ state: "detached", timeout: 5_000 }).catch(() => assert.fail("with kit off, the Plugins page's search does not filter"));
  await agent.click();
  await page.click(".inspector-tabs [role=tab] >> text=Settings");
  const maxSteps = page.getByLabel("Max steps");
  await maxSteps.waitFor({ timeout: 5_000 }).catch(() => assert.fail("with kit off, a plugin's settings form does not show"));
  assert.notEqual((await page.locator("[aria-label='Close details']").textContent())?.trim(), "", "with kit off, an icon button is blank");
  await maxSteps.fill("2.5");
  await maxSteps.press("Tab");
  assert.equal(
    await maxSteps.evaluate((input: HTMLInputElement) => input.validationMessage),
    "maxSteps must be a whole number",
    "with kit off, a bad value is not refused",
  );
  await maxSteps.fill("150");
  await maxSteps.press("Tab");
  await expose(page, "HostPlugins");
  await page
    .waitForFunction(() => window.services!.HostPlugins.list().find((plugin) => plugin.id === "agent.loop")!.config!.values.maxSteps === 150, undefined, {
      timeout: 5_000,
    })
    .catch(() => assert.fail("with kit off, a plugin's settings form does not save"));
  await filter.fill("");
  await kit.locator("input[type=checkbox]").click();
  await kit
    .locator("[role=switch]")
    .waitFor({ timeout: 5_000 })
    .catch(() => assert.fail("the plain switch did not turn kit back on"));
  assert.equal(await kitState(), "active", "kit is not back on");
  expectNoErrors("turning threads and kit off and on with the Plugins page open");

  // The table shows the plugins as they are organized: a row per domain, in order, folded until opened, which opens to
  // its plugins, a plugin's two halves one row of them.
  const domains = await page.evaluate(() =>
    [...document.querySelectorAll(".inspector-table [role=rowgroup]")].map((group) => group.getAttribute("aria-label") ?? ""),
  );
  assert.deepEqual(
    domains,
    [...domains].sort((a, b) => a.localeCompare(b)),
    "the Plugins page's domains are not in order",
  );
  const bash = page.locator(".inspector-row[data-key='host:tools.bash']");
  assert.equal(await bash.count(), 0, "a domain's plugins show before it is opened");
  await domainRow("tools").click();
  await bash.waitFor({ timeout: 5_000 }).catch(() => assert.fail("opening the tools domain does not show tools.bash, both halves"));
  await domainRow("tools").click();
  await bash.waitFor({ state: "detached", timeout: 5_000 }).catch(() => assert.fail("a domain does not fold again"));
  // A narrow page scrolls once: the table with the summary under it, or a plugin's details in the table's place. Two
  // panes each half the height cut both off.
  const wide = page.viewportSize()!;
  const close = page.locator("[aria-label='Close details']");
  if (await close.isVisible()) await close.click();
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".inspector-split")!).display === "block", undefined, { timeout: 5_000 });
  const stacked = await page.evaluate(() => {
    const table = document.querySelector(".inspector-table")!.getBoundingClientRect();
    const detail = document.querySelector(".inspector-detail")!.getBoundingClientRect();
    return { below: detail.top >= table.bottom, tableScrolls: getComputedStyle(document.querySelector(".inspector-table")!).overflowY !== "visible" };
  });
  assert.deepEqual(stacked, { below: true, tableScrolls: false }, "in a narrow page, the Plugins page's summary does not follow its table");
  if ((await domainRow("agent").getAttribute("aria-expanded")) !== "true") await domainRow("agent").click();
  await page.click(".inspector-row[data-key='host:agent.loop']");
  await page
    .waitForSelector(".inspector-table", { state: "hidden", timeout: 5_000 })
    .catch(() => assert.fail("in a narrow page, a plugin's details do not take the table's place"));
  await page.click("[aria-label='Close details']");
  await page
    .waitForSelector(".inspector-row[data-key='host:agent.loop']", { timeout: 5_000 })
    .catch(() => assert.fail("closing a plugin's details does not return to the table"));
  await page.setViewportSize(wide);

  // The runtime is not a plugin: with every plugin off that can be, the router and the messages still answer.
  const unlocked = plugins.filter((plugin) => !plugin.locked).map((plugin) => plugin.id);
  const configureAll = (enabled: boolean) =>
    page.evaluate(
      async ({ ids, enabled }) => {
        const { Client } = (await import("/src/ui/api.ts" as string)).api.contracts as Contracts;
        await (await window.lemma.service(Client))!.configure(Object.fromEntries(ids.map((id: string) => [id, { enabled }])));
      },
      { ids: unlocked, enabled },
    );
  const active = () =>
    page.evaluate(() =>
      window.lemma.plugins
        .list()
        .filter((plugin) => plugin.state === "active")
        .map((plugin) => plugin.id),
    );
  await configureAll(false);
  await page.waitForFunction((count) => window.lemma.plugins.list().filter((plugin) => plugin.state === "active").length === count, 4);
  assert.deepEqual(
    [...(await active())].sort(),
    ["frame.pages", "frame.shell", "settings.page", "settings.plugins"],
    "plugins still running with every plugin off",
  );
  const answers = await page.evaluate(async () => {
    const { Notify, Router } = (await import("/src/ui/api.ts" as string)).api.contracts as Contracts;
    const lemma = window.lemma;
    const notify = (await lemma.service(Notify))!;
    const id = notify.toast({ level: "info", message: "the runtime answers" });
    return { path: (await lemma.service(Router))!.location().pathname, kept: notify.toasts().some((toast) => toast.id === id) };
  });
  assert.deepEqual(answers, { path: "/settings/plugins", kept: true }, "with every plugin off, the runtime does not answer");
  await configureAll(true);
  await page.waitForFunction((count) => window.lemma.plugins.list().filter((plugin) => plugin.state === "active").length === count, plugins.length);
  expectNoErrors("turning every plugin off and on at once");

  // A web half providing part of the runtime is left out, saying so, and the app's own goes on: its toasts still show.
  await host.plugins({
    "my-notify.web.js": `export default ({ defineWebPlugin, contracts: { Notify } }) =>
      defineWebPlugin({ id: "my-notify", provides: { notify: Notify }, setup: () => ({ notify: {} }) });`,
  });
  await page
    .waitForFunction(() => window.lemma.plugins.list().some((plugin) => plugin.id === "my-notify" && plugin.problem !== undefined), undefined, {
      timeout: 10_000,
    })
    .catch(() => assert.fail("a web half providing Notify was not left out"));
  assert(
    warnings.some((warning) => warning.includes('"my-notify" is left out') && warning.includes('Stop providing "lemma-web/Notify"')),
    "a web half providing Notify was left out without a warning",
  );
  await page.evaluate(async () => {
    const { Notify } = (await import("/src/ui/api.ts" as string)).api.contracts as Contracts;
    (await window.lemma.service(Notify))!.toast({ level: "info", message: "still the app's own" });
  });
  await page
    .waitForSelector(".toast >> text=still the app's own", { timeout: 5_000 })
    .catch(() => assert.fail("toasts stopped with a web half providing Notify"));
  await host.plugins({ "my-notify.web.js": null });
  await page.waitForFunction(() => !window.lemma.plugins.list().some((plugin) => plugin.id === "my-notify"));
  expectNoErrors("a web half providing part of the runtime");

  // A web half is the plugin its file is named for (the host knows its id by that): one defining another is not run.
  await host.plugins({ "named.web.js": `export default ({ defineWebPlugin }) => defineWebPlugin({ id: "other", setup: () => {} });` });
  await page
    .waitForFunction(() => window.lemma.plugins.problems().some((problem: string) => problem.includes('defines "other"')), undefined, {
      timeout: 10_000,
    })
    .catch(() => assert.fail("a web half defining a plugin other than its file's name was not refused"));
  assert(!(await page.evaluate(() => window.lemma.plugins.list().some((plugin) => plugin.id === "other"))), "a misnamed web half ran");
  await host.plugins({ "named.web.js": null });
  await requiredKeep();
  return `booted; every part provided; ${toggled.length - locked.length} plugins turned off and on, ${locked.length} locked ones kept on (${locked.join(", ")}); the Plugins page filters, saves settings, and keeps its switches without kit; the runtime answers with every plugin off, and a web half providing Notify is left out; a folder plugin's stylesheet leaves with it, and turning off what a required plugin needs is refused`;
};

/**
 * The page refuses rows that leave out a plugin they require. Turning off what it needs rejects with why, though the
 * host has written the row, and the page runs on as it was.
 */
const requiredKeep = async () => {
  const { page } = await boot(await startHost({ files: keep, plugins: () => ({ keep: { required: true } }) }));
  const refused = await switchTo(page, "threads.client", false).then(
    () => "nothing refused",
    (error: unknown) => String(error),
  );
  assert.match(refused, /"keep" is required/, `turning off what a required plugin needs said ${refused}`);
  const running = await page.evaluate(() =>
    window.lemma.plugins
      .list()
      .filter((plugin) => ["keep", "threads.client"].includes(plugin.id) && plugin.state === "active")
      .map((plugin) => plugin.id),
  );
  assert.deepEqual(running.sort(), ["keep", "threads.client"], "the page did not run on as it was");
};
