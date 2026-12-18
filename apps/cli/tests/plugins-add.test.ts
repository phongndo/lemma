import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { parseSource } from "../src/install.ts";
import { invoke } from "./invoke.ts";

const sh = (cwd: string, file: string, ...args: string[]) => promisify(execFile)(file, args, { cwd });
/** What a command answered as JSON: its result, or its error, which goes to stderr. */
const answer = (result: { readonly out: string; readonly err: string }) => JSON.parse(result.out || result.err) as unknown;

describe("a plugin's source", () => {
  test("is a folder on disk, a git repository, or what npm packs", () => {
    expect(parseSource("/nonexistent-folder", "/")).toEqual({ kind: "npm", spec: "/nonexistent-folder" });
    expect(parseSource(".", process.cwd())).toEqual({ kind: "path", path: process.cwd() });
    expect(parseSource("github:someone/notes#v1", "/")).toEqual({ kind: "git", url: "https://github.com/someone/notes.git", ref: "v1" });
    expect(parseSource("git+https://example.com/notes.git", "/")).toEqual({ kind: "git", url: "https://example.com/notes.git" });
    expect(parseSource("git@example.com:someone/notes.git", "/")).toEqual({ kind: "git", url: "git@example.com:someone/notes.git" });
    expect(parseSource("https://example.com/someone/notes", "/")).toEqual({ kind: "git", url: "https://example.com/someone/notes" });
    for (const spec of ["notes", "notes@1.2.0", "@acme/notes", "file:/work/notes.tgz"]) expect(parseSource(spec, "/")).toEqual({ kind: "npm", spec });
    // npm packs in a folder of its own: a path it is given is found from where the command ran.
    expect(parseSource("file:../notes.tgz", "/work/here")).toEqual({ kind: "npm", spec: "file:/work/notes.tgz" });
    expect(parseSource("../notes.tgz", "/work/here")).toEqual({ kind: "npm", spec: "/work/notes.tgz" });
  });
});

describe("lemma plugins new and add", () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "lemma-plugins-add-"));
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  test("a new plugin passes the check, and installs from a folder, from git, and from npm, each checked first", async () => {
    const made = await invoke(["plugins", "new", "hello", "--dir", root, "--json"], join(root, "unused-home"));
    expect(made.code).toBe(0);
    const folder = join(root, "hello");
    expect(JSON.parse(made.out)).toMatchObject({ id: "hello", path: folder });

    const checked = await invoke(["plugins", "check", folder, "--json"], join(root, "check-home"));
    expect(checked.code).toBe(0);
    expect(JSON.parse(checked.out)).toMatchObject({ plugins: [{ id: "hello", state: "active", adds: ["lemma/tools: hello"] }], web: "./web.js", problems: [] });

    // From a folder: installed under its plugin's id, with where it came from.
    const home = join(root, "home");
    const added = await invoke(["plugins", "add", folder, "--yes", "--json"], home);
    expect(added.code).toBe(0);
    expect(existsSync(join(home, "plugins", "hello", "host.ts"))).toBe(true);
    expect(JSON.parse(readFileSync(join(home, "plugins", "hello", ".lemma-source.json"), "utf8"))).toMatchObject({ source: { kind: "path", path: folder } });
    // Not over one already there, unless forced, which it says before it asks; and not without a yes, with no one to ask.
    expect(answer(await invoke(["plugins", "add", folder, "--yes", "--json"], home))).toMatchObject({ error: { code: "Exists" } });
    expect(answer(await invoke(["plugins", "add", folder, "--json"], home))).toMatchObject({ error: { code: "Exists" } });
    expect(answer(await invoke(["plugins", "add", folder, "--json"], join(root, "home-2")))).toMatchObject({ error: { code: "NotConfirmed" } });

    // From git: a repository's head, its commit kept, in place of the one there, which is gone.
    await writeFile(join(home, "plugins", "hello", "OLD"), "");
    await sh(folder, "git", "init", "-q");
    await sh(folder, "git", "-c", "user.name=t", "-c", "user.email=t@t", "add", ".");
    await sh(folder, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "hello");
    const commit = (await sh(folder, "git", "rev-parse", "HEAD")).stdout.trim();
    const fromGit = await invoke(["plugins", "add", `git+file://${folder}`, "--yes", "--force", "--json"], home);
    expect(fromGit.code).toBe(0);
    expect(JSON.parse(fromGit.out)).toMatchObject({ id: "hello", installed: true, resolved: commit });
    expect(existsSync(join(home, "plugins", "hello", ".git"))).toBe(false);
    expect(existsSync(join(home, "plugins", "hello", "OLD"))).toBe(false);
    // Fetched beside the plugins folder, and gone once it is in.
    expect((await readdir(home)).filter((name) => name.startsWith(".lemma-add-"))).toEqual([]);

    // From npm: what it packs, its version kept.
    const fromNpm = await invoke(["plugins", "add", `file:${folder}`, "--yes", "--force", "--json"], home);
    expect(fromNpm.code).toBe(0);
    expect(JSON.parse(fromNpm.out)).toMatchObject({ id: "hello", installed: true, resolved: "0.1.0" });

    // Nothing of it runs before the yes: its host half would leave a mark as it loads.
    const marked = join(root, "marked");
    const mark = join(root, "LOADED");
    await mkdir(marked);
    await writeFile(join(marked, "package.json"), JSON.stringify({ name: "marked", version: "1.0.0", type: "module", lemma: { host: "./host.js" } }));
    await writeFile(
      join(marked, "host.js"),
      `import { writeFileSync } from "node:fs";\nimport { definePlugin } from "@lemma/core/plain";\nwriteFileSync(${JSON.stringify(mark)}, "");\nexport default definePlugin({ id: "marked", uses: [], setup: () => {} });\n`,
    );
    expect(answer(await invoke(["plugins", "add", marked, "--json"], join(root, "home-4")))).toMatchObject({ error: { code: "NotConfirmed" } });
    expect(existsSync(mark)).toBe(false);

    // Packed with no scripts, and only what the host does not supply installed: here a folder npm links and a package
    // it copies, with a command, not Effect.
    const tiny = join(root, "tiny");
    await mkdir(tiny);
    await writeFile(join(tiny, "package.json"), JSON.stringify({ name: "tiny", version: "1.0.0", main: "index.js" }));
    await writeFile(join(tiny, "index.js"), "module.exports = 1;\n");
    const tool = join(root, "tool");
    await mkdir(tool);
    await writeFile(join(tool, "package.json"), JSON.stringify({ name: "tool", version: "1.0.0", bin: { tool: "cli.js" } }));
    await writeFile(join(tool, "cli.js"), "#!/usr/bin/env node\n");
    await sh(tool, "npm", "pack", "--ignore-scripts", "--pack-destination", root);
    const needs = join(root, "needs");
    await mkdir(needs);
    const manifest = {
      name: "needs",
      version: "1.0.0",
      type: "module",
      scripts: { prepare: `node -e "require('fs').writeFileSync('PREPARED', '')"` },
      dependencies: { effect: "4.1.6", "@lemma/core": "workspace:*", tiny: `file:${tiny}`, tool: `file:${join(root, "tool-1.0.0.tgz")}` },
      lemma: { host: "./host.js" },
    };
    await writeFile(join(needs, "package.json"), JSON.stringify(manifest));
    await writeFile(
      join(needs, "host.js"),
      `import { definePlugin } from "@lemma/core/plain";\nexport default definePlugin({ id: "needs", uses: [], setup: () => {} });\n`,
    );
    // A path npm is given is found from where the command ran, not from where npm packs it.
    const withDeps = await invoke(["plugins", "add", "file:./needs", "--yes", "--json"], home, root);
    expect(withDeps.code, withDeps.err).toBe(0);
    const installed = join(home, "plugins", "needs");
    expect(existsSync(join(needs, "PREPARED"))).toBe(false);
    expect(existsSync(join(installed, "node_modules", "effect"))).toBe(false);
    expect(JSON.parse(readFileSync(join(installed, "package.json"), "utf8"))).toMatchObject({ dependencies: manifest.dependencies });
    // npm's links are relative, in it (the command) and out of it (the folder): both still resolve where it is installed.
    expect(existsSync(join(installed, "node_modules", "tiny", "index.js"))).toBe(true);
    expect((await lstat(join(installed, "node_modules", "tool"))).isSymbolicLink()).toBe(false);
    expect(await realpath(join(installed, "node_modules", ".bin", "tool"))).toBe(join(await realpath(installed), "node_modules", "tool", "cli.js"));

    // A web half alone is named for its package. A folder in a node_modules is copied, but for the node_modules in it,
    // and a relative link in it is copied as it is.
    const webOnly = join(root, "node_modules", "web-only");
    await mkdir(join(webOnly, "node_modules", "left-behind"), { recursive: true });
    await writeFile(join(webOnly, "package.json"), JSON.stringify({ name: "@acme/shade", version: "1.0.0", lemma: { web: "./web.js" } }));
    await writeFile(join(webOnly, "web.js"), `export default ({ defineWebPlugin }) => defineWebPlugin({ id: "shade", api: 6, setup: () => {} });\n`);
    await symlink("web.js", join(webOnly, "alias.js"));
    const shade = await invoke(["plugins", "add", webOnly, "--yes", "--json"], home);
    expect(shade.code, shade.err).toBe(0);
    expect(existsSync(join(home, "plugins", "shade", "web.js"))).toBe(true);
    expect(existsSync(join(home, "plugins", "shade", "node_modules"))).toBe(false);
    expect(await readlink(join(home, "plugins", "shade", "alias.js"))).toBe("web.js");

    // A package that is no plugin is not installed.
    await sh(
      folder,
      "node",
      "-e",
      "const f='package.json';const p=JSON.parse(require('fs').readFileSync(f));delete p.lemma;require('fs').writeFileSync(f,JSON.stringify(p))",
    );
    expect(answer(await invoke(["plugins", "add", folder, "--yes", "--json"], join(root, "home-3")))).toMatchObject({ error: { code: "NotAPlugin" } });
  }, 240_000);
});
