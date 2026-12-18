import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extensionPoints, walk } from "./sources.ts";

// The runtime is what no plugin can replace (AGENTS.md): the kernel, the runtime's contracts, the host and web
// runtimes, the planner, and the client. It stays small, so the parts that are plugins stay the ones that matter. Its
// size is held to a budget here, in tokens of source, raised only by editing the budget in the change that needs it:
// growth is then a decision someone made where it shows, not drift. Tokens rather than lines, so packing code onto
// fewer lines saves nothing, and comments cost nothing. `pnpm check` runs this.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Tokens of `src` per runtime package, at most: TypeScript and JavaScript alike. */
const BUDGET: Readonly<Record<string, number>> = {
  // Raised from 41,500 so a plugin is written without Effect: `field` (fields.ts) describes a config and a tool's
  // input, with titles, choices, bounds, and secrets, which before took an Effect Schema; and a promise-based hook
  // handler reads a stream `next` gives as an AsyncIterable and may return one (plain/index.ts), as a service's
  // stream already was. Every plugin author meets both, so the runtime holds them.
  "packages/core": 42_000,
  // Raised from about 17,300 (2,600 lines, as budgets were measured then) for profiles: which home a host runs for, and
  // the port it keeps, are decided before any plugin runs (`@lemma/contracts/profiles`, `Paths.root` and
  // `Paths.profile`), so they cannot be a plugin's. And for how every channel answers (channels.ts): a stream's elements
  // sent a chunk at a time, and a request's errors made only when it fails, which no plugin could do for the others.
  // Raised from 18,500 for the frontmatter parser (frontmatter.ts), one for the plugins that read Markdown files with
  // fields (skills, modes), which kept two that read them differently. Raised from 19,000 for the locks between
  // processes (fs.ts: `claimPidLock`, `holdFileLock`), which the host, the sessions store, credentials, and profiles
  // each wrote their own of; the host shrank by its copy. Raised from 20,500 for errors that keep their domain across
  // the wire (status.ts: `HostError.tag`, `errorCheck`, `isHostError`): every domain's check is made by it, and it
  // replaced the plugins' own `isCode`s, which read a domain's `NotFound` and a channel no plugin serves as one.
  "packages/contracts": 20_800,
  // Raised from about 20,600 (2,800 lines) for profiles: a host refuses a profile never made, and keeps its port, before
  // any plugin runs. Its launch is JavaScript (start.mjs, launch.mjs: the compile cache, Effect's bundle, its Node.js
  // flags), which loads before the compile cache is on, and is counted with the rest. Raised from about 22,100 (3,000
  // lines) to keep an installed Lemma and a checkout apart (paths.ts: each one's home and port, the other's home
  // refused, what its tools are told of its own), which the host, the CLI, and the desktop app decide before any plugin
  // runs.
  "packages/host": 23_000,
  "packages/composition": 7_500,
  // Raised from 14,500 for Effect UI: what the web app's view library, SolidJS, gave as a dependency the runtime now
  // holds itself, since Effect UI has none of it and every plugin draws with it. That is reactive state that plugins
  // share (reactive.ts, over Effect's atoms) and views that follow it, keep an instance's own state, portal, and draw
  // into a plugin's own DOM (live.ts), and text fields that keep fast typing, which Effect UI would write back over.
  // Raised from 19,500 for actions (data.ts): what a view does, issued as an Effect UI Command, which every plugin
  // declares and performs the same way and a test checks as data, so the runtime holds it. And views loaded on demand
  // (lazyViews), which keep what the first paint does not show out of the page's first script. Raised from 20,500 for
  // work kept per target (ops.ts): a run's or a read's end applies only while its target still holds its seq, which the
  // Plugins page, the keys and appearance pages, the branch menu, the mode menu, and the MCP switches each got wrong on
  // their own, in plugins of six domains. Raised from 21,500 for the guard on what a view makes as it draws: a view
  // draws under no owner, and an effect, a computed, a root, or a cleanup its render makes under none is reported, as a
  // state already was. Each is one per draw that nothing ends, which no plugin could see in another's view. Raised from
  // 21,600 for owners that end what they hold: a root made under an owner that has ended ends at once, one ended early
  // leaves its owner's list, and a throw in onMount is its owner's fault, not an error the page never catches. Raised
  // from 21,650 for one message per draw: a view sends Effect UI one message for the changes before it draws, not one
  // per change, which took a sixth off drawing a list whose rows each follow several atoms. Raised from 21,700 so work
  // ends with its owner (ops.ts, reactive.ts `abortSignal`, define.ts): a read a later one replaced, or whose view or
  // plugin ended, stops on the host rather than running on for an answer nobody reads. Raised from 22,100 for the
  // guard on what a plugin's setup makes: a state it makes lasts as long as the page, so each restart left one behind,
  // in plugins of every domain. A setup's state is reported once per plugin (`whileSettingUp`), and `ownSignal` is the
  // signal a setup owns, as `ownState` is the state. Raised from 22,276 for `Interactions.loaded`: whether the host's
  // questions have been listed, which only the runtime knows, so a plugin tells a question asked before the page loaded
  // from one asked after it.
  "packages/web": 22_284,
  "packages/client": 5_500,
};

/**
 * A source's tokens: each name, keyword, or number, each string, and each punctuation mark. Comments and whitespace
 * are not tokens.
 */
const tokenPattern = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|\s+|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|[\w$]+|[^\w$\s]/g;
const tokens = (file: string) => [...readFileSync(file, "utf8").matchAll(tokenPattern)].filter(([token]) => !/^(\/[/*]|\s)/.test(token)).length;

let over = false;
let total = 0;
let budgeted = 0;
for (const [pkg, budget] of Object.entries(BUDGET)) {
  const count = walk(join(root, pkg, "src"))
    .filter((file) => /\.(ts|tsx|mts|js|mjs|cjs)$/.test(file))
    .reduce((sum, file) => sum + tokens(file), 0);
  total += count;
  budgeted += budget;
  const verdict = count > budget ? "OVER" : "ok";
  if (count > budget) over = true;
  console.log(`${pkg.padEnd(22)} ${String(count).padStart(7)} / ${String(budget).padStart(7)} tokens  ${verdict}`);
}
console.log(`${"runtime".padEnd(22)} ${String(total).padStart(7)} / ${String(budgeted).padStart(7)} tokens`);

// What a plugin author meets, per domain: the extension points its contract declares.
const points = extensionPoints(root);
const domains = readdirSync(join(root, "domains"))
  .filter((domain) => statSync(join(root, "domains", domain)).isDirectory())
  .map((domain) => [domain, points.filter((point) => point.domain === domain).length] as const);
console.log(`extension points: ${points.length} (${domains.map(([domain, count]) => `${domain} ${count}`).join(", ")})`);

if (over) {
  console.error(
    `The runtime is over its budget (${relative(root, fileURLToPath(import.meta.url))}): move what grew into a plugin, or raise the budget in this change and say why.`,
  );
  process.exit(1);
}
