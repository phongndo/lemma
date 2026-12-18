import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { Effect } from "effect";
import type { Scope } from "effect";
import { errorMessage } from "@lemma/contracts";
import { checkPlugin } from "./check.ts";
import type { Runner } from "./check.ts";
import { CliError, ExitCode } from "./command.ts";
import type { Failure, Io, Output } from "./command.ts";
import { confirm } from "./confirm.ts";
import { homeOf } from "./connect.ts";

/*
 * `lemma plugins add <source>` and `lemma plugins new <id>`: a plugin from npm, from git, or from a folder on disk put
 * where the host loads it, once `plugins check` has loaded it in a host of its own and the person has said yes; and a
 * new folder plugin, both halves, written where the host loads it at once.
 */

const run = promisify(execFile);
/** A plugin id: what names its folder, its row in `config.jsonc`, and its channels (`<id>.<name>`). */
const ID = /^[a-z][a-z0-9-]*$/;
const fail = (code: string, message: string) => new CliError({ code, message, exit: ExitCode.failed });

/** Where a plugin comes from. */
export type Source =
  | { readonly kind: "path"; readonly path: string }
  | { readonly kind: "git"; readonly url: string; readonly ref?: string }
  | { readonly kind: "npm"; readonly spec: string };

/**
 * What `source` names: a folder on disk that exists (`./x`, `/x`, `~/x`); a git repository (`git+https://…`,
 * `git+file://…`, `git@…`, `github:owner/repo`, an `https://` address, or one ending `.git`), with an optional `#ref`;
 * else what npm packs (`name`, `name@1.2`, `@scope/name`, `./x.tgz`, `file:../x.tgz`), a path found from `cwd`.
 */
export const parseSource = (source: string, cwd: string): Source => {
  const at = (path: string) => (path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(cwd, path));
  const local = /^(\.|\/|~\/)/.test(source) ? at(source) : undefined;
  if (local !== undefined && statSync(local, { throwIfNoEntry: false })?.isDirectory() === true) return { kind: "path", path: local };
  const [address, ref] = source.split("#", 2) as [string, string | undefined];
  const github = /^github:([\w.-]+\/[\w.-]+)$/.exec(address);
  if (github !== null) return { kind: "git", url: `https://github.com/${github[1]}.git`, ...(ref === undefined ? {} : { ref }) };
  if (address.startsWith("git+") || address.startsWith("git@") || address.endsWith(".git") || /^https?:\/\//.test(address))
    return { kind: "git", url: address.replace(/^git\+/, ""), ...(ref === undefined ? {} : { ref }) };
  // npm packs in the stage, not here, so a path it is given is made absolute first.
  const file = /^file:(?!\/)(.+)$/.exec(source)?.[1];
  return { kind: "npm", spec: local ?? (file === undefined ? source : `file:${at(file)}`) };
};

/** What the host supplies a plugin (docs/configuration.md, "Your plugins"): not installed into it. */
const supplied = (name: string) => name === "effect" || name.startsWith("@lemma/") || name.startsWith("@effect/");

interface Manifest {
  readonly name?: string;
  readonly version?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly lemma?: { readonly host?: unknown; readonly web?: unknown };
}

const readManifest = (folder: string): Manifest | undefined => {
  try {
    return JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as Manifest;
  } catch {
    return undefined;
  }
};

/** Runs a command, failing with what it printed. */
const command = (code: string, file: string, args: readonly string[], cwd: string) =>
  Effect.tryPromise({
    try: () => run(file, args, { cwd, maxBuffer: 16 * 1024 * 1024 }),
    catch: (error) => {
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
      const said = String((error as { readonly stderr?: unknown }).stderr ?? "").trim();
      return fail(
        code,
        missing ? `${file} is not installed, which adding from this source needs` : `${file} ${args[0]} failed: ${said || errorMessage(error)}`,
      );
    },
  });

/** Fetches `source` into a folder of `stage`, and says what it fetched (an npm version, a git commit). */
const fetchInto = (source: Source, stage: string) =>
  Effect.gen(function* () {
    const folder = join(stage, "plugin");
    switch (source.kind) {
      case "path":
        // Its dependencies and history stay behind, matched within it, so a folder that is itself in one is copied too.
        // Its links are copied as they are, so a relative one in it points in the copy, not in the folder it came from.
        yield* Effect.promise(() =>
          cp(source.path, folder, {
            recursive: true,
            verbatimSymlinks: true,
            filter: (from) => !/(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(relative(source.path, from)),
          }),
        );
        return { folder, resolved: source.path };
      case "git": {
        const args = ["clone", "--depth", "1", ...(source.ref === undefined ? [] : ["--branch", source.ref]), "--", source.url, folder];
        yield* command("GitFailed", "git", args, stage);
        const { stdout } = yield* command("GitFailed", "git", ["rev-parse", "HEAD"], folder);
        yield* Effect.promise(() => rm(join(folder, ".git"), { recursive: true, force: true }));
        return { folder, resolved: stdout.trim() };
      }
      case "npm": {
        // Packed, not installed, and with no scripts: neither its own (prepack, prepare) nor its dependencies' run.
        const { stdout } = yield* command("NpmFailed", "npm", ["pack", source.spec, "--json", "--ignore-scripts", "--pack-destination", stage], stage);
        const [packed] = JSON.parse(stdout) as readonly { readonly filename: string; readonly version: string }[];
        if (packed === undefined) return yield* fail("NpmFailed", `npm pack ${source.spec} packed nothing`);
        yield* command("NpmFailed", "tar", ["-xzf", join(stage, packed.filename), "-C", stage], stage);
        yield* Effect.promise(() => rename(join(stage, "package"), folder));
        return { folder, resolved: packed.version };
      }
    }
  });

/** What the plugin needs that the host does not supply, by name and range. */
const ownDependencies = (manifest: Manifest): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(manifest.dependencies ?? {}).filter(([name]) => !supplied(name)));

/**
 * Installs `own` only, with no install scripts: npm installs every dependency a package.json lists, so it runs against
 * one listing these alone, and the plugin's own comes back after. What the host supplies is never installed beside it,
 * which would load a second Effect, or fail on a range only a workspace resolves.
 */
const installDependencies = (folder: string, own: Readonly<Record<string, string>>) => {
  if (Object.keys(own).length === 0) return Effect.void;
  const manifest = join(folder, "package.json");
  const kept = join(folder, ".package.json.lemma");
  return Effect.acquireUseRelease(
    Effect.promise(async () => {
      await rename(manifest, kept);
      await writeFile(manifest, `${JSON.stringify({ private: true, dependencies: own }, null, 2)}\n`);
    }),
    () => command("NpmFailed", "npm", ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock"], folder),
    () => Effect.promise(() => rename(kept, manifest)),
  );
};

const describe = (source: Source) =>
  source.kind === "path" ? source.path : source.kind === "git" ? `${source.url}${source.ref === undefined ? "" : `#${source.ref}`}` : source.spec;

const exists = (target: string) => fail("Exists", `${target} is there already: add --force to replace it, or remove it first`);

/**
 * `lemma plugins add <source>`: fetched into a folder of its own with nothing of it run, then, once the person says yes
 * to what its manifest says it is (`--yes` for a script), its own dependencies installed without their scripts, checked
 * by a host of its own (`plugins check`), and moved into the home's plugins folder, named for its plugin, where the
 * running host loads it. `.lemma-source.json` beside it says where it came from. A plugin already there, under its
 * package's name or its plugin's id, is replaced only with `--force`. A web half alone is named for its package.
 */
export const addPlugin = (
  input: string,
  options: { readonly yes: boolean; readonly force: boolean },
  io: Io,
  rerun: Runner,
): Effect.Effect<Output, Failure, Scope.Scope> =>
  Effect.gen(function* () {
    const source = parseSource(input, io.cwd);
    const pluginsDir = join(homeOf(io), "plugins");
    // Fetched beside the plugins folder, which the host watches, so it goes in with one rename and is never seen half
    // there. Its depth there is the same, so a relative link npm made, in it or out of it, still resolves.
    const stage = yield* Effect.acquireRelease(
      Effect.promise(async () => {
        await mkdir(pluginsDir, { recursive: true });
        return mkdtemp(join(dirname(await realpath(pluginsDir)), ".lemma-add-"));
      }),
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    );
    const { folder, resolved } = yield* fetchInto(source, stage);
    const manifest = readManifest(folder);
    const lemma = manifest?.lemma;
    if (manifest === undefined || lemma === undefined || (lemma.host === undefined && lemma.web === undefined))
      return yield* fail(
        "NotAPlugin",
        `${describe(source)} is not a Lemma plugin: its package.json names no halves ("lemma": { "host": "./plugin.ts", "web": "./web.js" })`,
      );
    // Its package's name, unscoped, is its plugin's id unless the check says otherwise, and a web half alone's always.
    const named = manifest.name?.replace(/^@[^/]+\//, "");
    if (!options.force && named !== undefined && ID.test(named) && existsSync(join(pluginsDir, named))) return yield* exists(join(pluginsDir, named));
    // Asked before anything of it runs, from what its manifest says it is.
    const own = ownDependencies(manifest);
    const halves = [
      ...(lemma.host === undefined ? [] : [`host half ${String(lemma.host)}`]),
      ...(lemma.web === undefined ? [] : [`web half ${String(lemma.web)}`]),
    ];
    const summary = [
      `${manifest.name ?? "a plugin"}${manifest.version === undefined ? "" : `@${manifest.version}`} from ${describe(source)}${resolved === describe(source) ? "" : ` (${resolved})`}`,
      `  ${halves.join(", ")}`,
      ...(Object.keys(own).length === 0
        ? []
        : [
            `  installs ${Object.entries(own)
              .map(([name, range]) => `${name}@${range}`)
              .join(", ")} from npm, with no install scripts`,
          ]),
    ];
    if (!options.yes) {
      if (io.ask === undefined) return yield* fail("NotConfirmed", `${summary.join("\n")}\nAdd --yes to install it without asking.`);
      io.out(summary.join("\n"));
      const yes = yield* confirm(io, "Check and install it? A host of its own runs it first, then yours, with access to your files and accounts.");
      if (!yes) return { json: { installed: false }, text: "Not installed.", exit: ExitCode.failed } satisfies Output;
    }
    yield* installDependencies(folder, own);
    // A web half alone loads in no host: it is named for its package, which names its folder too.
    const webOnly = lemma.host === undefined;
    // Its folder here is named `plugin`, and it is installed under its plugin's id, so that name is no problem.
    const checked = (yield* checkPlugin(folder, io, rerun, { renamed: true, webOnly })).json as {
      readonly plugins?: readonly { readonly id: string; readonly state: string; readonly provides: readonly string[]; readonly adds: readonly string[] }[];
      readonly problems?: readonly string[];
    };
    const plugins = checked.plugins ?? [];
    const id = webOnly ? named : plugins[0]?.id;
    const problems = [...(id === undefined || ID.test(id) ? [] : [`${id} is not a plugin id: name the package for its plugin`]), ...(checked.problems ?? [])];
    if (id === undefined || problems.length > 0)
      return {
        json: { source: describe(source), installed: false, ...checked, problems },
        text: [`${describe(source)} did not pass the check, so it was not installed:`, ...problems.map((problem) => `  ${problem}`)].join("\n"),
        exit: ExitCode.failed,
      } satisfies Output;
    const target = join(pluginsDir, id);
    if (!options.force && existsSync(target)) return yield* exists(target);
    yield* Effect.tryPromise({
      try: async () => {
        await writeFile(
          join(folder, ".lemma-source.json"),
          `${JSON.stringify({ source: source.kind === "path" ? { kind: "path", path: source.path } : source, resolved, at: new Date().toISOString() }, null, 2)}\n`,
        );
        // One there already (`--force`) is moved aside first, back if the new one cannot go in, and goes with the stage.
        const aside = join(stage, "replaced");
        const replacing = options.force && (await lstat(target).catch(() => undefined)) !== undefined;
        if (replacing) await rename(target, aside);
        await rename(folder, target).catch(async (error: unknown) => {
          if (replacing) await rename(aside, target);
          throw error;
        });
      },
      catch: (error) => fail("InstallFailed", `could not put it in ${target}: ${errorMessage(error)}`),
    });
    return {
      json: { id, installed: true, path: target, source: describe(source), resolved, plugins },
      text: `installed ${id} in ${target}: a running host loads it now (lemma plugins show ${id})`,
    } satisfies Output;
  });

/**
 * `lemma plugins new <id>`: a folder plugin with both halves, written where the host loads it (the home's plugins
 * folder, or `--dir`): a host half that gives the model a tool, a web half that adds a palette action, and a README.
 * The running host loads it as soon as it is written; `lemma plugins check` checks it.
 */
export const newPlugin = (id: string, options: { readonly dir?: string | undefined }, io: Io): Effect.Effect<Output, Failure> =>
  Effect.gen(function* () {
    if (!ID.test(id)) return yield* fail("BadId", `${id} is not a plugin id: lowercase letters, digits, and dashes, starting with a letter`);
    const parent = options.dir === undefined ? join(homeOf(io), "plugins") : resolve(io.cwd, options.dir);
    const folder = join(parent, id);
    if (existsSync(folder) && (yield* Effect.promise(() => readdir(folder))).length > 0)
      return yield* fail("Exists", `${folder} is there already, and not empty`);
    const tool = id.replaceAll("-", "_");
    const files: Record<string, string> = {
      "package.json": `${JSON.stringify({ name: id, version: "0.1.0", private: true, type: "module", lemma: { host: "./host.ts", web: "./web.js" } }, null, 2)}\n`,
      "host.ts": `import { definePlugin, field } from "@lemma/core/plain";
import { ToolResult, Tools } from "@lemma/tools";

/** ${id}'s host half: what the host runs. It gives the model the \`${tool}\` tool. */
export default definePlugin({
  id: "${id}",
  uses: ["lemma/tools@2"],
  // Settings › Plugins edits it, and the host checks a config row against it.
  config: { greeting: field.text({ default: "Hello", title: "Greeting", description: "What the tool says before the name" }) },
  setup: (_, { add, config }) => {
    add(Tools, {
      name: "${tool}",
      description: "Says hello to someone by name.",
      input: field.object({ name: field.text({ description: "Who to greet" }) }),
      execute: async ({ name }) => new ToolResult({ content: [{ type: "text", text: \`\${config.greeting}, \${name}, from ${id}\` }] }),
    });
  },
});
`,
      "web.js": `/** ${id}'s web half: what the web app runs. It adds "${id}: Say hello" to the command palette (⌘K). */
export default ({ defineWebPlugin, contracts: { Actions, Notify, Slots } }) =>
  defineWebPlugin({
    id: "${id}",
    api: 6,
    uses: ["lemma/actions@3"],
    requires: { slots: Slots, notify: Notify },
    setup: ({ slots, notify }) => {
      slots.add(Actions, {
        id: "${id}.hello",
        category: "${id}",
        title: "Say hello",
        run: () => notify.toast({ level: "info", message: "Hello from ${id}" }),
      });
    },
  });
`,
      "README.md": `# ${id}

A Lemma plugin with both halves:

- \`host.ts\`, which the host runs: it gives the model the \`${tool}\` tool.
- \`web.js\`, which the web app runs: it adds "Say hello" to the command palette.

The host loads it as it is saved. \`lemma plugins check\` in this folder says
what the host makes of it. Writing plugins (\`docs/plugins.md\` in Lemma's
source) says what a plugin can plug into.
`,
    };
    yield* Effect.promise(async () => {
      await mkdir(folder, { recursive: true });
      for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
    });
    return {
      json: { id, path: folder, files: Object.keys(files) },
      text: [
        `wrote ${id} in ${folder}: ${Object.keys(files).join(", ")}`,
        options.dir === undefined ? "a running host loads it now; lemma plugins check checks it" : `lemma plugins check ${folder} checks it`,
      ].join("\n"),
    } satisfies Output;
  });
