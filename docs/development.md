# Development

This page covers the dev shell, the checks, CI, running from a checkout, and
releases.

- The web app's conventions are in [its AGENTS.md](../apps/web/AGENTS.md).
- The core's checks and benchmarks are in [its README](../packages/core/README.md#develop).

## The dev shell

The dev shell supplies Node.js 24 and pnpm from [`flake.nix`](../flake.nix).
CI uses it too.

- Node runs the TypeScript sources directly, through type stripping. So source
  must use erasable syntax only. `erasableSyntaxOnly` enforces it.
- Processes run with `--conditions=lemma-source`. It selects `@lemma/core`'s
  and `@lemma/router`'s sources over their builds.
- The condition is Lemma's own, because dependencies publish a `source`
  condition for files they do not ship.

The type checker is [tsrs](https://github.com/oxc-project/tsrs), a Rust port of
TypeScript 7's compiler.

- Each package's `check` is `tsrs --noEmit`. The core's and router's builds are
  `tsrs -p`.
- It reports what TypeScript does. It is a few times faster, and uses under half
  the memory.
- It follows a TypeScript prerelease, which its version names. So a message can
  differ slightly from a stable `tsc`'s.
- The packed-package check (`pnpm package:check`) still type-checks a consumer
  with TypeScript itself, as the packages' users do.
- Its Linux binary links against glibc. On NixOS it runs through
  `programs.nix-ld`.

```sh
nix develop -c pnpm install --frozen-lockfile
nix develop -c pnpm check          # build, import boundaries, test hygiene, doc, size, and examples checks, lint, format check, type-check
nix develop -c pnpm test           # every package's tests
nix develop -c pnpm run ci         # check, then test: CI's check and test jobs in one
nix develop -c pnpm format         # write the formatting `pnpm check` expects
nix develop -c hk install          # git hooks (hk.pkl), below
```

`pnpm run ci` needs `run`, because `pnpm ci` is pnpm's own clean install.

The git hooks do this:

- On commit, they format and lint-fix the staged files.
- On push, they run `pnpm run ci`. The push check sees the working tree,
  uncommitted changes included.
- They call the dev shell's `hk`. So commit and push from inside
  `nix develop`.
- Set `HK=0` to skip them once.

Browser checks run in the `browser` shell, which supplies pinned Chromium on
Linux. They are the web app's `ui:check` and the core's `browser:check`. The
Chromium plugin's tests in `pnpm test` need a Chromium too, and skip without
one. CI's Linux test jobs run `pnpm test` in the `browser` shell. In the
default shell, those tests would drive the runner image's Chromium, a snapshot
that changes with each image. On macOS, do one of these:

- install Chromium with `nix develop .#browser -c pnpm exec playwright install chromium`;
- set `LEMMA_CHROMIUM` to an existing executable.

## CI

CI (`.github/workflows/check.yml`) runs its checks as parallel jobs. On Linux,
they run in the dev shell:

- `pnpm check`;
- the packed-package and browser checks;
- `pnpm test`, in two halves on runners of their own (`--shard=1/2`,
  `--shard=2/2`);
- the web app's `ui:check`, in two halves the same way.

On main, macOS runs `pnpm test` in thirds, with plain Node.js and pnpm. Pull
requests skip macOS, for two reasons:

- GitHub's free plan runs five macOS jobs at once. So one pull request's run
  queued behind another's.
- A Mac that pushes has run the tests in the pre-push hook.

`gh workflow run check.yml --ref <branch>` runs them on a branch.

The tests' shards are split by how long each file took (`scripts/test-shards.ts`,
from `scripts/test-durations.json`). So the shards end together. When they
drift apart, `nix develop -c pnpm test:durations` measures again.

The `passed` job succeeds only when every other job does. So it is the one
check a branch rule needs to require.

Daily, CI reruns every job on main, unchanged, so a flake shows.

A red run means a change broke something, not that a runner was slow.

- CI tries a failed test again, twice, a second apart
  (`--retry.count=2 --retry.delay=1000`).
- CI runs a UI check lane that failed once more (`--retry=1`).
- Locally, neither retries, so a flake shows at once.
- What a failed try saved is uploaded, even when a retry passes. That is a
  test's evidence, or a lane's traces.

A check that passes only on a retry still passes the run.

- It shows as a warning on the run and in its summary, with what its failed
  try said (`scripts/flaky.ts`).
- On main, the `flakes` job files it as an issue labelled `flaky`, or comments
  on its open issue. It names each runner the check flaked on
  (`scripts/file-issue.ts`).
- A failure to file leaves the run passed.

A flake is a race in the test or the code. Fix it, and close its issue.

The long checks are the Soak workflow's (`.github/workflows/soak.yml`). It runs
daily on main. Each check has a timeout of its own:

- the tests, with fresh seeds and many more random cases;
- the torture test;
- the mutation checks;
- the performance checks.

What a soak check finds is a bug to fix, not a change that broke.

- A check that fails, or hangs past its timeout, opens an issue labelled
  `soak`, or comments on its open one. The issue has the command that replays
  it, and the end of its output.
- The run still passes. It fails only when it cannot file what it found.

## Benchmarks

`node scripts/bench-compare.ts` compares
[the core's benchmarks](../packages/core/README.md#develop) with a base
revision. With `--harness`, it compares the harness's too. Its doc comment says
how it tells a change from noise.

`pnpm harness:bench` measures what the harness does per step, in simulated
time, as a session grows ([`@lemma/sim`](../packages/sim/README.md#the-harness-benchmark)).
Its counts are the same on every machine, and they are hard budgets.

`pnpm perf:check` runs these beside them. Each prints its numbers and writes
its report, as the others do. They have no budgets yet: they measure the
baselines that work on each target starts from.

| Script                 | What it measures                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------- |
| `pnpm threads:bench`   | The web's thread log append (`appendLog`) at 10, 1,000, and 10,000 events                    |
| `pnpm agent:bench`     | One step's request (`prepareRequest`) from a branch of 10, 1,000, and 10,000 events          |
| `pnpm transport:bench` | `Host.Info` on a WebSocket, idle and beside a stream whose reader stopped                    |
| `pnpm tools:bench`     | The host's peak RSS while `bash` prints 200 MB, with no listener, a fast one, and a slow one |
| `pnpm host:bench`      | A real host's RSS and heap before and after 100 edits to a plugin file                       |
| `pnpm web:size`        | The built web app's entry chunk and first load, raw, gzip, and brotli                        |

`pnpm perf:web` runs in the `browser` shell, apart from `perf:check`. It times
the built web app in Chromium on a thread of 1,000 messages: switching to it,
a keystroke in the composer, and a streamed answer. Its doc comment
(`apps/web/scripts/perf.ts`) says what each time spans. Its thread switch has
an advisory budget, which `LEMMA_PERF_ENFORCE=1` makes fail.

## Repository checks

`pnpm check` also runs the repository's own checks.

- **Size.** `scripts/size.ts` holds the runtime to a size budget.
  - The runtime is what no plugin can replace: the kernel, the runtime's
    contracts, the host and web runtimes, the planner, and the client.
  - The budget is in tokens, which leave out comments and whitespace.
  - A change that needs more raises the budget in the same change.
  - The script also prints how many extension points each domain's contract
    declares.
- **Extension points.** `scripts/examples-coverage.ts` fails on a registry,
  hook, event, slot, or part with no user.
  - A user adds to the point, handles it, or observes it, outside tests. It is
    a bundled plugin, an example, or a contract.
  - A point with no user is either given one (a plugin, or an example) or
    removed. There is no list of exceptions.
  - It also reports how many points the examples show. `--list` says which
    examples show each.
- **Docs.** `scripts/check-docs.ts` fails on a doc the code has left behind.
  - Each domain's README names every extension point its contract declares.
  - Each name in the tables of [Writing plugins](plugins.md) is one a contract
    exports.
  - Each hook and registry says how it composes, in an `@composition` line of
    its doc comment.
  - The core's and the router's docs link only within their packages. So a
    copy of those packages keeps every link working.
- **Test hygiene.** Tests wait for a condition, never a fixed time. They make
  their temporary files with `mkdtemp`.
  - `scripts/check-boundaries.ts` counts fixed waits and fixed temporary names
    per file.
  - It fails when a count rises above its recorded ceiling.

## Tests

To show that a test is flaky, or no longer is, run it many times at once:

```sh
nix develop -c pnpm stress apps/cli/tests/turns.test.ts --runs 30 --jobs 8
```

The runners' slower cores and disks can bring out a flake that never shows on
a fast machine. The Stress workflow (`.github/workflows/stress.yml`) runs the
same on a Linux or macOS runner, as Check runs there:

```sh
gh workflow run stress.yml --ref <branch> -f target=domains/workspace/tidy/tests/tidy.test.ts -f os=macos
```

Randomized tests run a fixed number of seeded cases in `pnpm test`. They run
many more in the Soak workflow, through `pnpm test:random`. A failure prints the
seed and path that replay it.

| Test                                              | Checks                                                                                                                            | Variables (`_RUNS`, `_SEED`, `_PATH`) |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `packages/core/tests/sequences.test.ts`           | the kernel's load, reload, fail, and restart sequences ([README](../packages/core/README.md#develop))                             | `LEMMA_SEQUENCE_*`                    |
| `domains/sessions/files/tests/simulation.test.ts` | the session log on a simulated disk that crashes, tears writes, and fails ([README](../domains/sessions/files/README.md#testing)) | `LEMMA_SIM_*`                         |
| `domains/agent/loop/tests/conversation.test.ts`   | random conversations and checkouts: every request is well formed and rebuilds from the log                                        | `LEMMA_CONVERSATION_*`                |
| `packages/sim/tests/world.test.ts`                | the harness in simulated time under a seed's workload and faults, crashes, and restarts ([README](../packages/sim/README.md))     | `LEMMA_HARNESS_*` (`_TICKS`)          |

Code a simulation runs reaches its disk, time, and randomness through seams.
That code is the sessions store, the agent loop, the tool registry, compaction,
and the kernel's step timings.

- It takes its disk as a `FileSystem` (`@lemma/contracts/fs`).
- It takes its time and timers from Effect's `Clock`.
- It takes its randomness from Effect's `Random`. Where randomness must stay
  unguessable, it takes it from the `IdSource` it is made with
  (`@lemma/contracts`).

So these tests control all of them. `scripts/check-boundaries.ts` fails on a
seamed file that reaches around them: to the wall clock, a timer, a random
source, or `node:fs`.

Its invariants are `assert`ed (`@lemma/core`), and the asserts stay on in
production. Checks too costly for every call run only under `Verify`, which a
simulation turns on. [`@lemma/testing`](../packages/testing/README.md) holds the
simulated disk and the contract conformance suites.

`scripts/mock-openai.ts` is a scripted provider for end-to-end runs without an
API key. `scripts/e2e.ts` starts it and a host for tests. The web app's
`ui:check` runs on such hosts too ([its AGENTS.md](../apps/web/AGENTS.md)).

`pnpm torture` tests the harness from the outside, under process faults
(`scripts/torture.ts`, in the Soak workflow):

- **Setup.** A real host, the scripted provider over HTTP, and the CLI.
- **Workload.** A seeded workload sends, retries, cancels, and withdraws
  prompts. Meanwhile the host is killed (`kill -9`) and restarted, or stopped
  (`SIGSTOP`) and continued.
- **Liveness.** Then every prompt is asked for again by its request id, and
  must reach the end of a turn.
- **Safety.** The logs, read back through the CLI, must show:
  - parents in order;
  - turns in pairs;
  - each tool call answered once;
  - each request placed at most once;
  - no command unsafe to repeat run twice.

Two options control it:

- `--seed` (`LEMMA_TORTURE_SEED`) replays the workload. The processes' timing
  is not replayed. So a failing run is not reproduced bit for bit, as the
  simulator's is.
- `--seconds` (`LEMMA_TORTURE_SECONDS`, default 30) sets how long the workload
  runs.

A failing simulation seed, fault-point test, or torture run saves its evidence
before its temporary files go. The evidence is:

- the seed, and the command that replays it;
- what the run did last;
- the disk or home it left, never credentials.

It goes under `LEMMA_TEST_ARTIFACTS`, the OS temp directory by default. CI
uploads it when a job fails
([`@lemma/testing`](../packages/testing/README.md#failure-evidence)).

`nix develop -c pnpm test:mutations` checks that the tests still catch what
they are for.

- It works in a copy of the working tree.
- It puts back faults one at a time: faults the harness has had, and faults a
  replacement provider could have. `scripts/test-mutations.ts` lists them.
- It fails when a fault's focused test no longer fails with an assertion.

## Running from a checkout

Keep `pnpm dev` running while you work. It starts the host, the web app's dev
server, and the desktop window on them.

- The host restarts when its code changes.
- The web app hot-reloads.
- Quitting the window leaves the rest running.
- Ctrl+C stops everything.

```sh
nix develop -c pnpm dev            # host (restarting on edits), dev server, and window; prints a browser link too
nix develop -c pnpm dev:desktop    # the window again, while `pnpm dev` runs
nix develop -c pnpm lemma status   # the CLI from the checkout, on the host `pnpm dev` runs
```

What runs from a checkout keeps apart from a Lemma you
[installed](installation.md). That covers `pnpm dev`, `dev:desktop`, `dev:web`,
`desktop`, `start`, and `lemma`. So the two run side by side, and a development
build never reaches your sessions and settings. Each has its own
(`KINDS` in `packages/host/src/paths.ts`):

|                                           | Installed                 | Checkout                            |
| ----------------------------------------- | ------------------------- | ----------------------------------- |
| Home, unless `LEMMA_HOME` names another   | `~/.lemma`                | `~/.lemma-dev`                      |
| The host's port                           | 7433                      | 7533                                |
| Its profiles' ports                       | 7434 up                   | 7534 up                             |
| Its service (systemd, launchd)            | `lemma`, `dev.lemma.host` | `dev-lemma`, `dev.lemma.dev-host`   |
| Its icon, in a window and a tab           | charcoal                  | [orange](../assets/brand/README.md) |
| Its name, in a window's and a tab's title | `lemma`                   | `lemma dev`                         |
| Its desktop app: name, links              | Lemma, `lemma://`         | Lemma Dev, `lemma-dev://`           |

- Neither runs a host on the other's home. Neither starts, stops, or restarts
  a host there.
- A `LEMMA_HOME` that names the other's home is refused, unless
  `LEMMA_ALLOW_OTHER_HOME=1`. That holds whether the variable came from the
  other's host or from your shell.
- A host tells the tools it runs its home only when that home is not its
  kind's own, such as a profile's home or another `LEMMA_HOME`. So `pnpm dev`
  run by an installed Lemma's agent uses `~/.lemma-dev`.
- `pnpm dev:web` alone proxies to the host running on the checkout's home.
  Without one, it proxies to 7533. `LEMMA_HOST_URL` names another host
  instead. Log in to a provider there once.
- Every checkout shares `~/.lemma-dev`, which has one host at a time.

## Releases

A release is an archive for each platform ([installation](installation.md)).
It holds:

- the `lemma` command;
- the host;
- the built web app;
- their production dependencies;
- the Node.js they run on.

`nix develop -c pnpm dist` builds this platform's archive into `dist/`, at the
checkout's version (`scripts/dist.ts`).

- `--target all` builds every platform's.
- `--version` sets the version.

`nix develop -c pnpm dist:check` installs the archive with `scripts/install.sh`.
It installs outside the checkout, with a `node` on PATH that fails. Then it
runs and checks:

- the host and its plugins;
- the web app;
- a TypeScript plugin file;
- the file search;
- the CLI the agent is told of;
- a turn on the scripted provider.

CI's `dist` job runs both commands for Linux on x64.

For tests, the installer and `lemma update` take two variables. `dist:check`
points them at a server of its own.

| Variable                 | What it names                                               | Default                          |
| ------------------------ | ----------------------------------------------------------- | -------------------------------- |
| `LEMMA_RELEASE_BASE_URL` | A directory holding the release's archive and its `.sha256` | the release on GitHub            |
| `LEMMA_RELEASE_API_URL`  | Where they ask which release is a channel's newest          | GitHub's API for this repository |

Each Check run keeps the Linux x64 archive it built, and the desktop app made
from it, for a week. The artifact is named `lemma-linux-x64`. So a pull
request can be tried before it is merged:

```sh
gh run download <run-id> --repo phongndo/lemma --name lemma-linux-x64 --dir /tmp/lemma-preview
(cd /tmp/lemma-preview && sha256sum -c ./*.sha256 && tar -xzf ./*.tar.gz)
LEMMA_HOME=/tmp/lemma-preview/home /tmp/lemma-preview/lemma-v*/bin/lemma serve      # in your project
```

An archive says what it is in `release.json`: its version, the commit it was
built from, and when. It carries the installer, which `lemma update` runs
([updating](installation.md#updating)).

The archive keeps the workspace's layout, because Lemma runs its TypeScript
sources.

- Node.js strips types only outside `node_modules`.
- The host finds the web app and each bundled plugin by its path in the
  workspace.

One machine builds every platform's archive. pnpm installs another platform's
prebuilt packages when told to (`--os`, `--cpu`, `--libc`). Nothing compiles
at install. So a dependency that must compile would fail that platform's
check.

`scripts/dist-config.ts` pins the Node.js an archive carries, by version and
checksum. Update the two together.

`nix develop .#desktop -c pnpm dist:desktop` builds this platform's desktop app
from its archive in `dist/`. `scripts/dist-desktop.ts` says what the app holds.

- On macOS, it builds a disk image.
- On Linux, it builds an AppImage and a Debian package. Linux builds either
  architecture's.

`nix develop .#desktop -c pnpm dist:desktop:check` opens the app as a user
would, outside the checkout (`scripts/dist-desktop-check.ts`). It checks:

- its window;
- the host it starts on Electron;
- that this host does what the archive's host does;
- quitting;
- a host the app's own `lemma` starts, on the app's Electron run as Node.js.

On Linux, it runs in a virtual display: put `xvfb-run -a` before `pnpm`. With
`--installed`, it opens the Debian package apt installed.

The `desktop` shell brings what Linux needs for both commands:

- nixpkgs' fpm, for the Debian package;
- on NixOS, the libraries Electron loads through nix-ld.

CI's `dist` job installs and opens Linux x64's app. The Nightly workflow does
the same for each platform's.

The macOS app is signed ad hoc, which Apple silicon requires of every app. It
is not signed with a Developer ID, so Gatekeeper asks before it opens.

Opening it without asking takes an Apple Developer Program membership. It then
takes:

- the membership's Developer ID certificate and an App Store Connect API key,
  as the Nightly workflow's secrets;
- those given to the macOS job as electron-builder reads them: `CSC_LINK` and
  `CSC_KEY_PASSWORD`, and `APPLE_API_KEY` (the key file's path) with
  `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`;
- `dist-desktop.ts` signing with the certificate and the hardened runtime,
  rather than ad hoc.

electron-builder notarizes an app it signed when those `APPLE_API_*` variables
are set.

Signing walks the app for the files to sign.

- electron-builder 26 signs with `@electron/osx-sign` 1.3.3, whose walk follows
  links.
- Through pnpm's links in the archive, it reaches the same packages again by
  every path to them. That is millions of paths for the archive's 15,000
  files, and it runs out of memory.
- A patch (`patches/@electron__osx-sign@1.3.3.patch`) has it look at a link
  rather than through it, as osx-sign 2 does
  ([osx-sign#372](https://github.com/electron/osx-sign/pull/372)).
- The patch goes when electron-builder signs with osx-sign 2.

Only the Nightly workflow builds the macOS app. To try a change to it before
merging, run Nightly on the branch without publishing (below).

Every build is a release. Stable is the one marked latest.

- **Nightly** (`.github/workflows/nightly.yml`) runs daily, and by hand.
  - It takes the newest commit on `main` whose Check run passed, unless the
    last release has it already.
  - It numbers it the next patch in the minor version `apps/cli/package.json`
    names. `0.2.0` is `0.2`: `v0.2.0`, `v0.2.1`, ….
  - It builds every platform's archive on one runner, and the desktop app made
    from each. macOS's app builds on a macOS runner.
  - It installs and runs each on its platform. It uses the installer, npm's
    launcher, and Homebrew's formula, and on macOS its cask too. The formula
    and cask are made for the files where they are, and installed from a tap
    of their own.
  - It publishes them as a GitHub prerelease, with its installer and Homebrew's
    formula and cask (`lemma.rb`, `lemma-cask.rb`, from `scripts/homebrew.ts`).
    Its notes list the pull requests since the release before.
  - Nightlies a month old that were not promoted are deleted, with their tags.
  - By hand with `publish` off, it builds and checks the commit it runs on
    instead, and publishes nothing.
    `gh workflow run nightly.yml --ref <branch> -f publish=false` tries a
    branch's release files on every platform, the macOS app and Homebrew's
    cask included. It keeps them as the run's artifacts for a week
    (`gh run download <run-id> --name lemma-desktop-darwin-arm64`).
- **Promote** (`.github/workflows/promote.yml`) runs by hand. It makes a
  nightly the stable release: the newest, or the version you give.
  - It marks the release latest, and not a prerelease.
  - It rewrites the release's notes to cover everything since the last stable
    release.
  - Nothing is rebuilt.
  - It refuses a release older than the stable one, unless asked to roll back.
    Then that release is the stable one again, for new installs. A stable user
    already on the newer one stays there. They stay until they go back by
    version (`lemma update 0.2.5`), or a newer release is promoted.
  - Then the package managers that install stable releases get the release:
    - npm's `lemma-harness`, at its version (`packaging/npm`). A version
      published already is tagged `latest` again.
    - the Nix package's `nix/release.json`. Promote builds and runs the
      package, then commits the file to `main`.
    - Homebrew's tap. It takes up the release's formula and cask within the
      hour. It takes them at once when `HOMEBREW_TAP_TOKEN` lets Promote tell
      it. That is a token that may dispatch phongndo/homebrew-tap's workflows.

To ship a change:

1. Merge it.
2. Let a nightly carry it, or run the Nightly workflow.
3. Use that nightly yourself.
4. Promote it: `gh workflow run promote.yml -f version=0.2.7`.

- To start a new minor version, set `apps/cli/package.json`'s version (`0.3.0`)
  in a pull request. The next nightly is `v0.3.0`.
- A run that fails publishes nothing, and is safe to run again.
- A published release's files are never changed. A fix is the next nightly.
- When a stable release turns out bad and the fix is not ready, put the one
  before back: `gh workflow run promote.yml -f version=0.2.5 -f rollback=true`.

The Nightly workflow attests each file's build provenance before publishing it
([verifying a release](installation.md#verifying-a-release)).

npm publishes `lemma-harness` by trusted publishing. npm's settings for the
package name `promote.yml` in this repository as its publisher. So Promote needs
no token.

- A package's first publish comes before it has those settings. So it takes
  `NPM_TOKEN` as a secret: an npm token that may publish the package. Promote
  uses the token while it is set.
- A rollback tags a version published already as `latest` again. Trusted
  publishing does not cover that, so it takes `NPM_TOKEN` too.
