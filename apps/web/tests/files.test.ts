import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WebFile } from "@lemma/contracts";
import { createFileLoader } from "../src/ui/files.ts";

// The page's sheet of utilities is the app's to compile; here only whether the loader asks again matters.
vi.mock("../src/ui/utilities.ts", () => ({ compileUtilities: async () => "" }));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lemma-files-"));
  // The scripts' class names: fetched as text, here always there.
  vi.stubGlobal("fetch", async () => new Response("", { status: 200 }));
  vi.stubGlobal("document", { createElement: () => ({ dataset: {}, remove: () => {} }), head: { append: () => {} } });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

const script = (name: string): WebFile => ({
  name,
  plugin: name.replace(/\.web\.mjs$/, ""),
  source: "user",
  kind: "script",
  path: join(dir, name),
  url: pathToFileURL(join(dir, name)).href,
});

const plugin = (id: string) => `export default { id: ${JSON.stringify(id)}, layer: () => undefined };\n`;

describe("loading web halves", () => {
  test("a script whose import failed is imported again by the next load, and says so", async () => {
    const loader = createFileLoader(undefined, async () => ({}));
    const file = script("notes.web.mjs");
    // The host is restarting: the file cannot be had yet.
    const first = await loader.load([file]);
    expect(first.plugins).toEqual([]);
    expect(first.problems[0]).toContain("cannot load");
    expect(first.retry).toBe(true);

    await writeFile(file.path, plugin("notes"));
    const second = await loader.load([file]);
    expect(second.plugins.map((entry) => entry.plugin.id)).toEqual(["notes"]);
    expect(second.problems).toEqual([]);
    expect(second.retry).toBe(false);
  });

  test("a script that loaded, or exports no plugin, is kept until its file changes", async () => {
    const loader = createFileLoader(undefined, async () => ({}));
    const good = script("notes.web.mjs");
    const wrong = script("other.web.mjs");
    await writeFile(good.path, plugin("notes"));
    await writeFile(wrong.path, "export default 1;\n");
    const first = await loader.load([good, wrong]);
    expect(first.retry).toBe(false);
    expect(first.problems).toHaveLength(1);
    // The same URLs again are the same results, without importing either again.
    await writeFile(wrong.path, plugin("other"));
    const second = await loader.load([good, wrong]);
    expect(second.plugins.map((entry) => entry.plugin)).toEqual(first.plugins.map((entry) => entry.plugin));
    expect(second.problems).toEqual(first.problems);
  });

  test("class names that could not be fetched are fetched again by the next load", async () => {
    const loader = createFileLoader(undefined, async () => ({}));
    const file = script("notes.web.mjs");
    await writeFile(file.path, plugin("notes"));
    const fetches = vi.fn(async () => new Response("", { status: 503, statusText: "Restarting" }));
    vi.stubGlobal("fetch", fetches);
    const first = await loader.load([file]);
    expect(first.retry).toBe(true);
    expect(first.problems[0]).toContain("Tailwind classes");
    vi.stubGlobal("fetch", async () => new Response("", { status: 200 }));
    const second = await loader.load([file]);
    expect(second.retry).toBe(false);
    expect(second.problems).toEqual([]);
  });

  test("forgets a file no longer listed, so what it keeps does not grow with each edit", async () => {
    const loader = createFileLoader(undefined, async () => ({}));
    const notes = script("notes.web.mjs");
    const other = script("other.web.mjs");
    await writeFile(notes.path, plugin("notes"));
    await writeFile(other.path, plugin("other"));
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => (fetched.push(url), new Response("", { status: 200 })));
    await loader.load([notes]);
    // An edit lists the file under a new URL; here another file stands for it.
    await loader.load([other]);
    // Listed again, it is read afresh: nothing of it was kept while it was not listed.
    await loader.load([notes]);
    expect(fetched).toEqual([notes.url, other.url, notes.url]);
  });

  test("links a plugin's stylesheet only while it runs, and none as a plan is made", async () => {
    const linked = new Set<string>();
    vi.stubGlobal("document", {
      createElement: () => {
        const link = { dataset: {}, href: "", remove: () => void linked.delete(link.href) };
        return link;
      },
      head: { append: (link: { href: string }) => void linked.add(link.href) },
    });
    const loader = createFileLoader(undefined, async () => ({}));
    const style = (name: string, plugin?: string): WebFile => ({
      name,
      ...(plugin === undefined ? {} : { plugin }),
      source: "user",
      kind: "style",
      path: join(dir, name),
      url: `/api/web/user@1/${name}`,
    });
    const files = [style("theme.css"), style("ticker/ticker.css", "ticker")];
    // Loading files for a plan, which may yet be refused, restyles nothing.
    await loader.load(files);
    expect([...linked]).toEqual([]);
    loader.styles(files, () => true);
    expect([...linked].sort()).toEqual(["/api/web/user@1/theme.css", "/api/web/user@1/ticker/ticker.css"]);
    // Its plugin turned off: its stylesheet goes, and one of no plugin stays.
    loader.styles(files, (id) => id !== "ticker");
    expect([...linked]).toEqual(["/api/web/user@1/theme.css"]);
  });
});
