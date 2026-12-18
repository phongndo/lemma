import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Effect, Layer, Result } from "effect";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect } from "@lemma/client";
import type { Host } from "@lemma/client";
import { definePlugin, makeCore, PluginContext } from "@lemma/core";
import type { Plugin } from "@lemma/core";
import { HostControl, HostError } from "@lemma/contracts";
import { FileChannels, FileSearchError, FileSearchers, Workspace, WorkspaceChannels, WorkspaceError } from "@lemma/workspace";
import { readDiscovery } from "@lemma/contracts/discovery";
import { pathsPlugin } from "@lemma/contracts/testing";
import transport from "@lemma/transport-server";
import workspace, { makeWorkspace, matchName, parseWorktrees } from "../src/index.ts";

// Isolate every git call, ours and the plugin's, from the machine's config.
beforeAll(() => {
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
});

let dir: string;
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "lemma-workspace-")));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A repository on `main` with local identity and, unless `empty`, one commit. */
const repo = async (name = "repo", { empty = false } = {}) => {
  const root = path.join(dir, name);
  await fs.mkdir(root);
  sh(root, "init", "-q", "-b", "main");
  sh(root, "config", "user.name", "Test");
  sh(root, "config", "user.email", "test@example.com");
  if (!empty) await commit(root, "a.txt", "one\n", "first");
  return root;
};

let clock = 1_700_000_000;
/** Commits with strictly increasing dates so recency ordering is deterministic. */
const commit = async (root: string, file: string, content: string, message: string) => {
  await fs.writeFile(path.join(root, file), content);
  sh(root, "add", file);
  const date = `@${clock++} +0000`;
  execFileSync("git", ["commit", "-q", "-m", message], {
    cwd: root,
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    stdio: "ignore",
  });
};

/**
 * The tests that run git start a process per step, up to a dozen in a test: well under a second on a laptop, but past
 * vitest's 5 s when the whole suite loads the machine.
 */
const GIT_TIMEOUT = 60_000;

const ws = makeWorkspace({ home: "/nonexistent-home", worktrees: "/nonexistent-home/worktrees" });
const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const failure = async <A>(effect: Effect.Effect<A, WorkspaceError>): Promise<WorkspaceError> => {
  const result = await Effect.runPromise(Effect.result(effect));
  if (Result.isSuccess(result)) throw new Error("expected a WorkspaceError");
  return result.failure;
};

describe("status", { timeout: GIT_TIMEOUT }, () => {
  it("expands ~ and treats relative paths as missing", async () => {
    expect(await run(ws.status("relative/dir"))).toEqual({ path: "relative/dir", exists: false });
    expect(await run(makeWorkspace({ home: dir, worktrees: path.join(dir, "trees") }).status("~"))).toEqual({ path: dir, exists: true });
  });

  it("reports a missing path, a file, and a plain directory", async () => {
    await fs.writeFile(path.join(dir, "file"), "x");
    expect(await run(ws.status(path.join(dir, "missing")))).toEqual({ path: path.join(dir, "missing"), exists: false });
    expect(await run(ws.status(path.join(dir, "file")))).toEqual({ path: path.join(dir, "file"), exists: false });
    expect(await run(ws.status(dir))).toEqual({ path: dir, exists: true });
  });

  it("knows the branch of a repository with no commits", async () => {
    const root = await repo("empty", { empty: true });
    await fs.writeFile(path.join(root, "new.txt"), "x");
    expect(await run(ws.status(root))).toEqual({
      path: root,
      exists: true,
      git: { root, branch: "main", changes: 1, ahead: 0, behind: 0 },
    });
  });

  it("reports a clean repository from a subdirectory, then counts changes without touching the index", async () => {
    const root = await repo();
    await fs.mkdir(path.join(root, "sub"));
    const clean = await run(ws.status(path.join(root, "sub")));
    expect(clean.git).toEqual({ root, branch: "main", head: sh(root, "rev-parse", "--short", "HEAD"), changes: 0, ahead: 0, behind: 0 });
    expect(clean.git?.head).toMatch(/^[0-9a-f]{7,12}$/);

    await fs.writeFile(path.join(root, "a.txt"), "changed\n");
    await fs.writeFile(path.join(root, "b.txt"), "staged\n");
    sh(root, "add", "b.txt");
    await fs.writeFile(path.join(root, "c.txt"), "untracked\n");
    sh(root, "mv", "a.txt", "renamed.txt");
    const indexBefore = await fs.stat(path.join(root, ".git", "index"));
    // renamed.txt (a rename record plus its original path), b.txt, c.txt.
    expect((await run(ws.status(root))).git?.changes).toBe(3);
    expect((await fs.stat(path.join(root, ".git", "index"))).mtimeMs).toBe(indexBefore.mtimeMs);
  });

  it("reports a detached HEAD as a null branch", async () => {
    const root = await repo();
    sh(root, "switch", "-q", "--detach", "HEAD");
    const state = await run(ws.status(root));
    expect(state.git).toMatchObject({ branch: null, head: sh(root, "rev-parse", "--short", "HEAD") });
  });

  it("counts commits ahead of and behind the upstream", async () => {
    const origin = path.join(dir, "origin.git");
    const root = await repo();
    sh(dir, "clone", "-q", "--bare", root, origin);
    sh(root, "remote", "add", "origin", origin);
    sh(root, "fetch", "-q", "origin");
    sh(root, "branch", "-q", "--set-upstream-to=origin/main");
    // One commit only upstream (pushed from a second clone), two only local.
    const other = path.join(dir, "other");
    sh(dir, "clone", "-q", origin, other);
    sh(other, "config", "user.name", "Test");
    sh(other, "config", "user.email", "test@example.com");
    await commit(other, "theirs.txt", "x", "theirs");
    sh(other, "push", "-q", "origin", "main");
    await commit(root, "b.txt", "x", "second");
    await commit(root, "c.txt", "x", "third");
    sh(root, "fetch", "-q", "origin");
    expect((await run(ws.status(root))).git).toMatchObject({ branch: "main", upstream: "origin/main", ahead: 2, behind: 1, changes: 0 });
  });
});

/** A repo with local branches main, old, new and a remote with main, new, remote-only, and HEAD. */
const withRemote = async () => {
  const upstream = await repo("upstream");
  sh(upstream, "switch", "-q", "-c", "remote-only");
  await commit(upstream, "r.txt", "x", "remote only");
  sh(upstream, "switch", "-q", "-c", "new");
  await commit(upstream, "n.txt", "x", "new upstream");
  sh(upstream, "switch", "-q", "main");
  const root = path.join(dir, "clone");
  sh(dir, "clone", "-q", upstream, root);
  sh(root, "config", "user.name", "Test");
  sh(root, "config", "user.email", "test@example.com");
  sh(root, "switch", "-q", "-c", "old");
  await commit(root, "o.txt", "x", "old");
  sh(root, "switch", "-q", "new");
  await commit(root, "n2.txt", "x", "newest");
  sh(root, "switch", "-q", "main");
  return root;
};

describe("branches", { timeout: GIT_TIMEOUT }, () => {
  it("lists local branches by recency, then remote-tracking ones without a local branch", async () => {
    const root = await withRemote();
    const listed = await run(ws.branches(root));
    expect(listed.map((branch) => [branch.name, branch.current, branch.remote])).toEqual([
      ["new", false, false],
      ["old", false, false],
      ["main", true, false],
      ["origin/remote-only", false, true],
    ]);
    expect(listed[0]!.updatedAt).toBeGreaterThan(listed[1]!.updatedAt);
    expect(listed[0]!.updatedAt % 1000).toBe(0);
  });

  it("fails NotFound for a missing directory and NotRepository outside a work tree", async () => {
    expect(await failure(ws.branches(path.join(dir, "missing")))).toMatchObject({ reason: "NotFound" });
    expect(await failure(ws.branches(dir))).toMatchObject({ reason: "NotRepository", path: dir });
  });
});

describe("checkout", { timeout: GIT_TIMEOUT }, () => {
  it("switches to an existing branch and returns the new status", async () => {
    const root = await withRemote();
    expect(await run(ws.checkout(root, "old"))).toMatchObject({ path: root, git: { branch: "old", changes: 0 } });
  });

  it("creates a branch from HEAD", async () => {
    const root = await repo();
    const head = sh(root, "rev-parse", "HEAD");
    expect((await run(ws.checkout(root, "feature/x", { create: true }))).git?.branch).toBe("feature/x");
    expect(sh(root, "rev-parse", "HEAD")).toBe(head);
    expect(await failure(ws.checkout(root, "main", { create: true }))).toMatchObject({ reason: "Failed", message: expect.stringContaining("already exists") });
  });

  it("checks out a remote-tracking branch as a local branch that tracks it", async () => {
    const root = await withRemote();
    const state = await run(ws.checkout(root, "origin/remote-only"));
    expect(state.git).toMatchObject({ branch: "remote-only", upstream: "origin/remote-only", ahead: 0, behind: 0 });
  });

  it("rejects invalid names before running git switch", async () => {
    const root = await repo();
    for (const name of ["bad..name", "-f", "with space", "@{-1}", ""]) {
      expect(await failure(ws.checkout(root, name))).toMatchObject({ reason: "InvalidName" });
    }
  });

  it("refuses to overwrite a conflicting local change, with git's explanation", async () => {
    const root = await repo();
    sh(root, "switch", "-q", "-c", "other");
    await commit(root, "a.txt", "other\n", "diverge");
    sh(root, "switch", "-q", "main");
    await fs.writeFile(path.join(root, "a.txt"), "local edit\n");
    const error = await failure(ws.checkout(root, "other"));
    expect(error).toMatchObject({ reason: "Failed", path: root });
    expect(error.message).toContain("would be overwritten by checkout");
    expect(await fs.readFile(path.join(root, "a.txt"), "utf8")).toBe("local edit\n");
    expect(sh(root, "branch", "--show-current")).toBe("main");
  });
});

describe("plugin", { timeout: GIT_TIMEOUT }, () => {
  it("provides Workspace", async () => {
    const state = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const paths = pathsPlugin(dir);
          const core = yield* makeCore([paths, workspace]);
          return yield* core.run(Effect.flatMap(Workspace, (service) => service.status(dir)));
        }),
      ),
    );
    expect(state).toEqual({ path: dir, exists: true });
  });
});

/**
 * What the host provides the transport besides `Paths`; these tests reach only `HostControl.composition`, the client's
 * probe, and its process, which the transport writes to transport.json.
 */
const control = definePlugin({
  id: "host",
  provides: [HostControl],
  layer: Layer.succeed(HostControl, {
    composition: Effect.succeed({ id: "test", plugins: [] }),
    runtime: [],
    process: { pid: process.pid, startedAt: 0 },
  } as never),
});

/** The plugin behind a real transport, with `extra` beside it, and `body` given a client of that host. */
const served = (body: (client: Host) => Promise<void>, extra: readonly Plugin[] = []) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const home = path.join(dir, "home");
        yield* Effect.promise(() => fs.mkdir(home));
        yield* makeCore([transport, pathsPlugin(home), control, workspace, ...extra], {
          configs: { "transport.server": { port: 0 }, "workspace.local": { worktrees: path.join(dir, "trees") } },
        });
        const found = yield* readDiscovery(home);
        if (found === undefined) return yield* Effect.die(new Error("no discovery file"));
        const client = yield* Effect.acquireRelease(
          Effect.promise(() => connect({ url: found.url, token: found.token })),
          (client) => Effect.promise(() => client.close()),
        );
        yield* Effect.promise(() => body(client));
      }),
    ),
  );

/** The host's refusal of a call that should fail. */
const refusal = (call: Promise<unknown>): Promise<HostError> =>
  call.then(
    () => Promise.reject(new Error("expected the call to fail")),
    (error: unknown) => (error instanceof HostError ? error : Promise.reject(error)),
  );

/** A file searcher that records what it is asked, and the effect that takes it out of `FileSearchers`. */
const fakeSearcher = () => {
  const asked: unknown[] = [];
  let remove: Effect.Effect<void> = Effect.void;
  const plugin = definePlugin({
    id: "fake-search",
    layer: Layer.effectDiscard(
      Effect.gen(function* () {
        const owner = yield* PluginContext;
        remove = yield* owner.add(FileSearchers, {
          id: "fake-search",
          search: (cwd, query, options) => {
            asked.push({ cwd, query, options });
            if (cwd === "/missing") return Effect.fail(new FileSearchError({ path: cwd, reason: "NotFound", message: `"${cwd}" is not a directory` }));
            return { root: cwd, entries: [{ path: `${query}.ts`, kind: "file" }], truncated: false };
          },
        });
      }).pipe(Effect.orDie),
    ),
  });
  return { plugin, asked, remove: () => Effect.runPromise(remove) };
};

describe("channels", { timeout: GIT_TIMEOUT }, () => {
  it("serves every workspace call and file search, each with what it does", () =>
    served(async (client) => {
      const listed = (await client.channel.list()).filter((channel) => channel.source === "workspace.local");
      const declared = [...Object.values(WorkspaceChannels), ...Object.values(FileChannels)];
      expect(listed.map(({ id, kind }) => `${kind} ${id}`).sort()).toEqual(declared.map(({ id, kind }) => `${kind} ${id}`).sort());
      for (const channel of listed) expect(channel).toMatchObject({ title: expect.any(String), description: expect.any(String) });
    }));

  it("answers each workspace call as the service does, typed by its declaration", () =>
    served(async (client) => {
      const root = await repo();
      expect(await client.channel.call(WorkspaceChannels.status, { path: root })).toMatchObject({ path: root, exists: true, git: { root, branch: "main" } });
      expect((await client.channel.call(WorkspaceChannels.browse, { partialPath: `${dir}/re` })).entries.map((entry) => entry.path)).toEqual([root]);
      sh(root, "branch", "dev");
      expect((await client.channel.call(WorkspaceChannels.branches, { path: root })).map((branch) => branch.name).sort()).toEqual(["dev", "main"]);
      expect((await client.channel.call(WorkspaceChannels.checkout, { path: root, branch: "dev" })).git?.branch).toBe("dev");
      expect((await client.channel.call(WorkspaceChannels.checkout, { path: root, branch: "topic", create: true })).git?.branch).toBe("topic");
      // Into the worktree root the plugin's config names.
      const tree = await client.channel.call(WorkspaceChannels.createWorktree, { path: root, branch: "feat/x", base: "main" });
      expect(tree).toMatchObject({ path: path.join(dir, "trees", "repo", "feat-x"), git: { branch: "feat/x", worktreeOf: root } });
      const made = path.join(dir, "made", "deep");
      expect(await client.channel.call(WorkspaceChannels.createDirectory, { path: made })).toEqual({ path: made, exists: true });
    }));

  it("fails a refused call with its reason as the code and the path as the subject", () =>
    served(async (client) => {
      const root = await repo();
      const plain = path.join(dir, "plain");
      await fs.mkdir(plain);
      expect(await refusal(client.channel.call(WorkspaceChannels.branches, { path: plain }))).toMatchObject({ code: "NotRepository", subject: plain });
      expect(await refusal(client.channel.call(WorkspaceChannels.createDirectory, { path: plain }))).toMatchObject({ code: "Exists", subject: plain });
      expect(await refusal(client.channel.call(WorkspaceChannels.createWorktree, { path: root, branch: "bad..name" }))).toMatchObject({
        code: "InvalidName",
        subject: root,
      });
      expect(await refusal(client.channel.call(WorkspaceChannels.checkout, { path: root, branch: "nope" }))).toMatchObject({
        code: "Failed",
        subject: root,
        message: expect.stringContaining("invalid reference: nope"),
      });
    }));

  it("searches files with the first file searcher, passing only the options the caller gave", () => {
    const searcher = fakeSearcher();
    return served(
      async (client) => {
        expect(await client.channel.call(FileChannels.search, { cwd: "/work", query: "app", limit: 5, kind: "file" })).toEqual({
          root: "/work",
          entries: [{ path: "app.ts", kind: "file" }],
          truncated: false,
        });
        expect(await client.channel.call(FileChannels.search, { cwd: "/work", query: "", within: "src" })).toMatchObject({ root: "/work" });
        // Strictly: an option the caller left out is no key at all.
        expect(searcher.asked).toStrictEqual([
          { cwd: "/work", query: "app", options: { limit: 5, kind: "file" } },
          { cwd: "/work", query: "", options: { within: "src" } },
        ]);
        expect(await refusal(client.channel.call(FileChannels.search, { cwd: "/missing", query: "" }))).toMatchObject({
          code: "NotFound",
          subject: "/missing",
        });
        // Refused by the host, before any searcher sees it.
        expect(await refusal(client.channel.call("files.search", { cwd: "/work", query: "", limit: 0 }))).toMatchObject({
          code: "InvalidPayload",
          subject: "files.search",
        });
        expect(searcher.asked).toHaveLength(3);
      },
      [searcher.plugin],
    );
  });

  it("answers file search Unavailable while no plugin searches files, rather than going away", () => {
    const searcher = fakeSearcher();
    return served(
      async (client) => {
        expect(await client.channel.call(FileChannels.search, { cwd: "/work", query: "app" })).toMatchObject({ root: "/work" });
        await searcher.remove();
        expect(await refusal(client.channel.call(FileChannels.search, { cwd: "/work", query: "app" }))).toMatchObject({
          code: "Unavailable",
          subject: "/work",
        });
        expect((await client.channel.list()).map((channel) => channel.id)).toContain("files.search");
      },
      [searcher.plugin],
    );
  });
});

describe("browse", { timeout: GIT_TIMEOUT }, () => {
  const names = (listing: { entries: readonly { name: string }[] }) => listing.entries.map((entry) => entry.name);

  it("lists child directories of a path ending in a slash, marking repositories", async () => {
    await repo("zeta");
    await fs.mkdir(path.join(dir, "alpha"));
    await fs.mkdir(path.join(dir, ".hidden"));
    await fs.writeFile(path.join(dir, "file.txt"), "not a directory");
    const listing = await run(ws.browse(`${dir}/`));
    expect(listing.parent).toBe(dir);
    expect(names(listing)).toEqual(["alpha", "zeta"]);
    expect(listing.entries.find((entry) => entry.name === "zeta")).toEqual({ name: "zeta", path: path.join(dir, "zeta"), git: true, matches: [] });
    expect(listing.truncated).toBe(false);
  });

  it("filters by the typed name, prefix matches first, hidden only when asked", async () => {
    for (const name of ["lemma", "my-lemma", "other", ".lemma-cache"]) await fs.mkdir(path.join(dir, name));
    expect(names(await run(ws.browse(`${dir}/LEM`)))).toEqual(["lemma", "my-lemma"]);
    // Letters in order match too, after prefix and substring matches.
    expect(names(await run(ws.browse(`${dir}/lma`)))).toEqual(["lemma", "my-lemma"]);
    expect((await run(ws.browse(`${dir}/lem`))).entries[0]!.matches).toEqual([0, 1, 2]);
    expect(names(await run(ws.browse(`${dir}/.le`)))).toEqual([".lemma-cache"]);
  });

  it("follows symlinks to directories, expands ~, and lists nothing for missing or relative parents", async () => {
    await fs.mkdir(path.join(dir, "real"));
    await fs.symlink(path.join(dir, "real"), path.join(dir, "link"));
    await fs.symlink(path.join(dir, "nowhere"), path.join(dir, "dangling"));
    expect(names(await run(ws.browse(`${dir}/`)))).toEqual(["link", "real"]);
    const home = makeWorkspace({ home: dir, worktrees: path.join(dir, "trees") });
    expect((await run(home.browse("~/"))).parent).toBe(dir);
    expect(names(await run(home.browse("~/re")))).toEqual(["real"]);
    expect((await run(ws.browse(`${dir}/missing/`))).entries).toEqual([]);
    expect((await run(ws.browse("relative/pa"))).entries).toEqual([]);
  });
});

describe("matchName", () => {
  it("ranks prefix over substring over scattered, tighter scattered first", () => {
    expect(matchName("lemma", "le")).toEqual({ score: 3, matches: [0, 1] });
    expect(matchName("my-lemma", "lem")).toEqual({ score: 2, matches: [3, 4, 5] });
    expect(matchName("lemma", "lma")!.matches).toEqual([0, 2, 4]);
    expect(matchName("b-s-s-long-name", "bss")!.score).toBeLessThan(matchName("bss", "bss")!.score);
    expect(matchName("lemma", "x")).toBeUndefined();
  });
});

describe("createDirectory", { timeout: GIT_TIMEOUT }, () => {
  it("creates missing parents, returns the new status, and refuses existing paths", async () => {
    const target = path.join(dir, "new", "project");
    const status = await run(ws.createDirectory(target));
    expect(status).toEqual({ path: target, exists: true });
    expect((await failure(ws.createDirectory(target))).reason).toBe("Exists");
    await fs.writeFile(path.join(dir, "file"), "");
    expect((await failure(ws.createDirectory(path.join(dir, "file")))).reason).toBe("Exists");
    expect((await failure(ws.createDirectory("relative/dir"))).reason).toBe("NotFound");
  });
});

describe("worktrees", { timeout: GIT_TIMEOUT }, () => {
  it("creates a worktree under the worktree root on a new branch from the base", async () => {
    const root = await repo();
    await commit(root, "b.txt", "two\n", "second");
    const trees = path.join(dir, "trees");
    const ws2 = makeWorkspace({ home: "/nonexistent-home", worktrees: trees });
    const status = await run(ws2.createWorktree(root, { branch: "feat/x", base: "HEAD~1" }));
    expect(status.path).toBe(path.join(trees, "repo", "feat-x"));
    expect(status.git).toMatchObject({ branch: "feat/x", worktreeOf: root, changes: 0 });
    expect(sh(status.path, "rev-parse", "HEAD")).toBe(sh(root, "rev-parse", "HEAD~1"));
    // The main work tree is not a linked worktree.
    expect((await run(ws2.status(root))).git?.worktreeOf).toBeUndefined();
  });

  it("takes a free name when the branch or folder exists, and reports branches checked out elsewhere", async () => {
    const root = await repo();
    const ws2 = makeWorkspace({ home: "/nonexistent-home", worktrees: path.join(dir, "trees") });
    const first = await run(ws2.createWorktree(root, { branch: "task" }));
    const second = await run(ws2.createWorktree(root, { branch: "task" }));
    expect(first.git?.branch).toBe("task");
    expect(second.git?.branch).toBe("task-2");
    expect(second.path).toBe(path.join(dir, "trees", "repo", "task-2"));
    const listed = await run(ws2.branches(root));
    expect(listed.find((branch) => branch.name === "task")?.worktree).toBe(first.path);
    expect(listed.find((branch) => branch.name === "main")).toMatchObject({ current: true });
    expect(listed.find((branch) => branch.name === "main")?.worktree).toBeUndefined();
  });

  it("starts from the base's remote version when asked, fetched first, and not tracking it", async () => {
    const origin = await repo("origin");
    const clone = path.join(dir, "clone");
    sh(dir, "clone", "-q", origin, clone);
    // The remote moves on after the clone: only a fetch sees it.
    await commit(origin, "b.txt", "two\n", "on the remote");
    const ws2 = makeWorkspace({ home: "/nonexistent-home", worktrees: path.join(dir, "trees") });
    const status = await run(ws2.createWorktree(clone, { branch: "feat/y", fromRemote: true }));
    expect(sh(status.path, "rev-parse", "HEAD")).toBe(sh(origin, "rev-parse", "HEAD"));
    expect(sh(clone, "rev-parse", "main")).not.toBe(sh(origin, "rev-parse", "HEAD"));
    expect(() => sh(status.path, "rev-parse", "--abbrev-ref", "feat/y@{upstream}")).toThrow();
    // Without it, the local branch as it is.
    const local = await run(ws2.createWorktree(clone, { branch: "feat/z", base: "main" }));
    expect(sh(local.path, "rev-parse", "HEAD")).toBe(sh(clone, "rev-parse", "main"));
    // A repository with no remote has none to start from.
    expect((await failure(ws2.createWorktree(origin, { branch: "x", fromRemote: true }))).message).toContain("has no remote branch to start from");
  });

  it("rejects invalid names and non-repositories", async () => {
    const root = await repo();
    expect((await failure(ws.createWorktree(root, { branch: "bad..name" }))).reason).toBe("InvalidName");
    await fs.mkdir(path.join(dir, "plain"));
    expect((await failure(ws.createWorktree(path.join(dir, "plain"), { branch: "x" }))).reason).toBe("NotRepository");
  });
});

describe("places", { timeout: GIT_TIMEOUT }, () => {
  it("files a worktree, and a folder inside one, under its repository's main work tree", async () => {
    const root = await repo();
    await fs.mkdir(path.join(root, "pkg"));
    const ws2 = makeWorkspace({ home: dir, worktrees: path.join(dir, "trees"), record: path.join(dir, "worktrees.json") });
    const tree = await run(ws2.createWorktree(root, { branch: "feat/x" }));
    await fs.mkdir(path.join(tree.path, "pkg"));
    const plain = path.join(dir, "plain");
    await fs.mkdir(plain);
    expect(await run(ws2.places([root, tree.path, path.join(tree.path, "pkg"), plain, "~/plain"]))).toEqual([
      { path: root, exists: true, project: root, worktree: false, branch: "main" },
      { path: tree.path, exists: true, project: root, worktree: true, branch: "feat/x", made: true },
      { path: path.join(tree.path, "pkg"), exists: true, project: path.join(root, "pkg"), worktree: true, branch: "feat/x", made: true },
      { path: plain, exists: true, project: plain, worktree: false },
      { path: plain, exists: true, project: plain, worktree: false },
    ]);
    sh(tree.path, "checkout", "-q", "--detach");
    expect((await run(ws2.places([tree.path])))[0]?.branch).toBeNull();
  });

  it("files a repository reached through a symlink, and its worktrees, as git names it", async () => {
    const root = await repo();
    const link = path.join(dir, "link");
    await fs.symlink(dir, link);
    const ws2 = makeWorkspace({ home: dir, worktrees: path.join(link, "trees"), record: path.join(dir, "worktrees.json") });
    const tree = await run(ws2.createWorktree(path.join(link, "repo"), { branch: "x" }));
    const [main, worktree] = await run(ws2.places([path.join(link, "repo"), tree.path]));
    expect(main).toMatchObject({ path: path.join(link, "repo"), project: root, worktree: false });
    expect(worktree).toMatchObject({ path: tree.path, project: root, worktree: true, made: true });
    // Gone, it is found by the path it was reached by, through the symlink, and a folder in it too.
    await run(ws2.removeWorktree(tree.path));
    expect(await run(ws2.places([tree.path, path.join(tree.path, "pkg")]))).toEqual([
      { path: tree.path, exists: false, project: root, worktree: true, branch: "x", made: true },
      { path: path.join(tree.path, "pkg"), exists: false, project: path.join(root, "pkg"), worktree: true, branch: "x", made: true },
    ]);
  });

  it("reads the branch of a repository whose refs are a reftable, which a HEAD file does not hold", async (context) => {
    const root = path.join(dir, "reftable");
    try {
      execFileSync("git", ["init", "-q", "-b", "main", "--ref-format=reftable", root], { stdio: "ignore" });
    } catch {
      return context.skip("this git has no reftable");
    }
    expect((await run(ws.places([root])))[0]).toMatchObject({ project: root, branch: "main" });
  });

  it("keeps a removed worktree made or removed here under its project, and forgets one deleted by hand", async () => {
    const root = await repo();
    const record = path.join(dir, "worktrees.json");
    const ws2 = makeWorkspace({ home: dir, worktrees: path.join(dir, "trees"), record });
    const tree = await run(ws2.createWorktree(root, { branch: "feat/x" }));
    const elsewhere = path.join(dir, "elsewhere");
    sh(root, "worktree", "add", "-q", "-b", "other", elsewhere);
    const byHand = path.join(dir, "by-hand");
    sh(root, "worktree", "add", "-q", "-b", "third", byHand);
    await run(ws2.removeWorktree(tree.path));
    await run(ws2.removeWorktree(elsewhere));
    sh(root, "worktree", "remove", byHand);
    expect(await run(ws2.places([tree.path, elsewhere, byHand]))).toEqual([
      { path: tree.path, exists: false, project: root, worktree: true, branch: "feat/x", made: true },
      { path: elsewhere, exists: false, project: root, worktree: true, branch: "other" },
      { path: byHand, exists: false, project: byHand, worktree: false },
    ]);
    // One made elsewhere and removed here can be made again too.
    expect((await run(ws2.restoreWorktree(elsewhere))).git?.branch).toBe("other");
    // Without a record, a removed worktree is just a missing folder.
    expect((await run(makeWorkspace({ home: dir, worktrees: path.join(dir, "trees") }).places([tree.path])))[0]).toMatchObject({
      project: tree.path,
      worktree: false,
    });
  });
});

describe("worktree lifecycle", { timeout: GIT_TIMEOUT }, () => {
  it("lists a repository's linked worktrees, from it or from one of them", async () => {
    const root = await repo();
    const ws2 = makeWorkspace({ home: dir, worktrees: path.join(dir, "trees") });
    const a = await run(ws2.createWorktree(root, { branch: "a" }));
    const b = await run(ws2.createWorktree(root, { branch: "b" }));
    sh(b.path, "checkout", "-q", "--detach");
    expect(await run(ws2.worktrees(root))).toEqual([
      { path: a.path, branch: "a" },
      { path: b.path, branch: null },
    ]);
    expect(await run(ws2.worktrees(a.path))).toEqual(await run(ws2.worktrees(root)));
    await fs.rm(a.path, { recursive: true });
    expect((await run(ws2.worktrees(root)))[0]).toEqual({ path: a.path, branch: "a", missing: true });
    expect(await run(ws2.worktrees(await repo("lonely")))).toEqual([]);
  });

  it("removes a clean worktree and keeps its branch; refuses one with changes unless forced, and the main work tree", async () => {
    const root = await repo();
    const ws2 = makeWorkspace({ home: dir, worktrees: path.join(dir, "trees") });
    const tree = await run(ws2.createWorktree(root, { branch: "feat/x" }));
    await commit(tree.path, "b.txt", "two\n", "on the branch");
    await run(ws2.removeWorktree(tree.path));
    expect(await fs.stat(tree.path).catch(() => undefined)).toBeUndefined();
    expect(sh(root, "branch", "--list", "feat/x")).toContain("feat/x");

    const dirty = await run(ws2.createWorktree(root, { branch: "dirty" }));
    await fs.writeFile(path.join(dirty.path, "new.txt"), "untracked\n");
    expect((await failure(ws2.removeWorktree(dirty.path))).message).toContain("--force");
    await run(ws2.removeWorktree(dirty.path, { force: true }));
    expect(await fs.stat(dirty.path).catch(() => undefined)).toBeUndefined();

    expect((await failure(ws2.removeWorktree(root))).reason).toBe("NotRepository");
    expect((await failure(ws2.removeWorktree(path.join(dir, "missing")))).reason).toBe("NotFound");
  });

  it("restores a removed worktree made here on its branch, with its commits", async () => {
    const root = await repo();
    const ws2 = makeWorkspace({ home: dir, worktrees: path.join(dir, "trees"), record: path.join(dir, "worktrees.json") });
    const tree = await run(ws2.createWorktree(root, { branch: "feat/x" }));
    await commit(tree.path, "b.txt", "two\n", "on the branch");
    const tip = sh(tree.path, "rev-parse", "HEAD");
    expect((await failure(ws2.restoreWorktree(tree.path))).reason).toBe("Exists");
    await run(ws2.removeWorktree(tree.path));
    const restored = await run(ws2.restoreWorktree(tree.path));
    expect(restored.git).toMatchObject({ branch: "feat/x", worktreeOf: root });
    expect(sh(tree.path, "rev-parse", "HEAD")).toBe(tip);

    // Deleted by hand, git still lists it, and restoring forgets that entry first: that one only, not another worktree
    // whose folder is missing now (on a drive not mounted, say), as a prune would.
    const other = await run(ws2.createWorktree(root, { branch: "other" }));
    await fs.rename(other.path, `${other.path}-away`);
    await fs.rm(tree.path, { recursive: true });
    expect((await run(ws2.restoreWorktree(tree.path))).git?.branch).toBe("feat/x");
    expect((await run(ws2.worktrees(root))).find((listed) => listed.branch === "other")).toMatchObject({ missing: true });
    await fs.rename(`${other.path}-away`, other.path);

    await run(ws2.removeWorktree(tree.path));
    sh(root, "branch", "-D", "feat/x");
    expect((await failure(ws2.restoreWorktree(tree.path))).message).toContain("feat/x is gone");
    expect((await failure(ws2.restoreWorktree(path.join(dir, "never")))).reason).toBe("NotFound");
  });

  it("reads git's porcelain list, its fields NUL-terminated, or ended by newlines from a git before -z", () => {
    const fields = [
      "worktree /r",
      "HEAD 1",
      "branch refs/heads/main",
      "",
      "worktree /t/a b",
      "HEAD 2",
      "detached",
      "",
      "worktree /t/c",
      "HEAD 3",
      "branch refs/heads/feat/c",
      "prunable gitdir file points to non-existent location",
      "",
      "",
    ];
    const expected = [
      { path: "/r", branch: "main" },
      { path: "/t/a b", branch: null },
      { path: "/t/c", branch: "feat/c", missing: true },
    ];
    expect(parseWorktrees(fields.join("\0"))).toEqual(expected);
    expect(parseWorktrees(fields.slice(0, -1).join("\n"), "\n")).toEqual(expected);
  });
});
