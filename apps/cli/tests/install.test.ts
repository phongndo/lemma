import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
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
    for (const spec of ["notes", "notes@1.2.0", "@acme/notes", "file:../notes.tgz"]) expect(parseSource(spec, "/")).toEqual({ kind: "npm", spec });
  });
});

describe("lemma plugins new and add", () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "lemma-install-"));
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
    // Not over one already there, unless forced; and not without a yes when there is no one to ask.
    expect(answer(await invoke(["plugins", "add", folder, "--yes", "--json"], home))).toMatchObject({ error: { code: "Exists" } });
    expect(answer(await invoke(["plugins", "add", folder, "--json"], join(root, "home-2")))).toMatchObject({ error: { code: "NotConfirmed" } });

    // From git: a repository's head, its commit kept.
    await sh(folder, "git", "init", "-q");
    await sh(folder, "git", "-c", "user.name=t", "-c", "user.email=t@t", "add", ".");
    await sh(folder, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "hello");
    const commit = (await sh(folder, "git", "rev-parse", "HEAD")).stdout.trim();
    const fromGit = await invoke(["plugins", "add", `git+file://${folder}`, "--yes", "--force", "--json"], home);
    expect(fromGit.code).toBe(0);
    expect(JSON.parse(fromGit.out)).toMatchObject({ id: "hello", installed: true, resolved: commit });
    expect(existsSync(join(home, "plugins", "hello", ".git"))).toBe(false);

    // From npm: what it packs, its version kept.
    const fromNpm = await invoke(["plugins", "add", `file:${folder}`, "--yes", "--force", "--json"], home);
    expect(fromNpm.code).toBe(0);
    expect(JSON.parse(fromNpm.out)).toMatchObject({ id: "hello", installed: true, resolved: "0.1.0" });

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
