// @vitest-environment happy-dom
import { WorkspaceChannels } from "@lemma/workspace";
import type { WorkspaceStatus } from "@lemma/workspace";
import type { WorkspaceService } from "@lemma/workspace/web";
import { extendWebPlugin, get, root, state } from "@lemma/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "../src/index.ts";

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
  localStorage.clear();
});

/** A promise and what settles it, for a test to answer a call when it chooses. */
const deferred = <A>() => {
  let resolve!: (value: A) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
/** Lets what is under way run on: the microtasks queued now and those they queue, with no timer. */
const settled = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

const statusOf = (path: string, branch = "main"): WorkspaceStatus =>
  ({ path, exists: true, git: { root: path, branch, head: "abc", changes: 0, ahead: 0, behind: 0 } }) as unknown as WorkspaceStatus;

/**
 * Runs the plugin's setup over fakes, with a thread shown in `shown` (none: a new thread with no project picked). Each
 * status asked waits in `statuses` for the test to answer it; where folders sit is answered at once.
 */
const start = (shown: string | undefined) => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const active = state<{ readonly id: string; readonly cwd: string } | undefined>(shown === undefined ? undefined : { id: "t1", cwd: shown });
  const statuses: { readonly path: string; readonly done: (value: WorkspaceStatus) => void }[] = [];
  const opened: string[] = [];
  const startedIn: (string | undefined)[] = [];
  const services = {
    client: {
      connected: () => true,
      info: () => ({ home: "/home/me" }),
      channel: {
        call: (channel: unknown, args: any) => {
          if (channel === WorkspaceChannels.places) return Promise.resolve(args.paths.map((path: string) => ({ path, project: path, exists: true })));
          if (channel === WorkspaceChannels.status) {
            const answer = deferred<WorkspaceStatus>();
            statuses.push({ path: args.path, done: answer.resolve });
            return answer.promise;
          }
          throw new Error(`unexpected call ${String(channel)}`);
        },
      },
    },
    notify: { toast: () => 0, report: () => {} },
    threads: {
      list: () => [],
      active: () => get(active),
      activeId: () => get(active)?.id,
      pendingCwd: () => undefined,
      running: () => [],
      startIn: (dir: string | undefined) => void startedIn.push(dir),
      newThread: async (dir: string) => void opened.push(dir),
    },
  };
  const context = {
    id: "workspace.client",
    onCleanup: () => {},
    listen: () => {},
    after: () => () => {},
    action:
      (_name: string, fn: (...args: any[]) => unknown) =>
      (...args: any[]) =>
        void fn(...args),
  };
  let workspace!: WorkspaceService;
  root((dispose) => {
    ends.push(dispose);
    workspace = definition.setup(services, context).workspace;
  });
  return { workspace, statuses, opened, startedIn, active };
};

describe("a thread in no project", () => {
  it("opens one when asked, even while the automatic start is still on its way", async () => {
    const { workspace, statuses, opened } = start(undefined);
    // With nothing shown, a start in no project begins by itself: it asks whether the folder is there (as the status
    // of the folder shown asks too).
    await vi.waitFor(() => expect(statuses.map((call) => call.path)).toEqual(["/home/me/scratch", "/home/me/scratch"]));
    const asked = workspace.newStandalone();
    for (const call of statuses) call.done(statusOf("/home/me/scratch"));
    await asked;
    expect(opened).toEqual(["/home/me/scratch"]);
  });
});

describe("the working folder's status", () => {
  it("keeps the newest answer, and a status set meanwhile, over an older answer arriving late", async () => {
    const { workspace, statuses } = start("/p");
    await vi.waitFor(() => expect(statuses).toHaveLength(1));
    void workspace.refresh();
    await vi.waitFor(() => expect(statuses).toHaveLength(2));
    statuses[1]!.done(statusOf("/p", "newer"));
    await vi.waitFor(() => expect(workspace.status()?.git?.branch).toBe("newer"));
    statuses[0]!.done(statusOf("/p", "older"));
    await settled();
    expect(workspace.status()?.git?.branch).toBe("newer");
    // A branch switched here sets the status while another ask is on its way: the ask's answer may be from before it.
    void workspace.refresh();
    await vi.waitFor(() => expect(statuses).toHaveLength(3));
    workspace.setStatus(statusOf("/p", "switched"));
    statuses[2]!.done(statusOf("/p", "before the switch"));
    await settled();
    expect(workspace.status()?.git?.branch).toBe("switched");
  });
});
