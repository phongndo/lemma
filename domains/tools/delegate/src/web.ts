import type { SessionInfo } from "@lemma/sessions";
import { ComposerNotices, ContextViews, sessionTitle, ThreadHeader, Threads, ThreadWaits, ToolViews, waitingOn } from "@lemma/threads";
import type { ContextViewProps, ThreadsService, ToolBodyProps, ToolDisplaysProps } from "@lemma/threads";
import { AgentIcon, Avatar, ChevronIcon, Icon, StopIcon } from "@lemma/look";
import { Client, Slots, defineWebPlugin, get, latest, local, memo, ref, set, view } from "@lemma/web";
import type { Content, LiveH, SlotsService } from "@lemma/web";
import { elapsed } from "@lemma/web/format";
import { createNow } from "@lemma/web/now";
import {
  agentOfCall,
  agentsLabel,
  callDetails,
  childrenOf,
  DELEGATE,
  endedState,
  groupStatus,
  isActive,
  outcomesOf,
  parseNotice,
  SOURCE,
  stateLabel,
  stateOf,
} from "./agents.ts";
import type { AgentOutcome, AgentState } from "./agents.ts";
import styles from "./delegate.css?inline";
import { createStops } from "./stop.ts";

/** How many avatars a group stacks before "+n". */
const STACKED = 4;

/** A time of day, as a finished agent's row gives it: `2:07 AM`. */
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

const firstLine = (text: string | undefined) => (text ?? "").trim().split("\n")[0]!.trim();

/** One line of an answer for a row: markdown's marks and links made plain. */
const plain = (text: string | undefined) =>
  firstLine(
    (text ?? "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[`*_#>]/g, "")
      .replace(/\s+/g, " "),
  );

interface Deps {
  readonly threads: ThreadsService;
  readonly slots: SlotsService;
  readonly now: () => number;
  /** Opens an agent's thread, as the plugin's action. */
  readonly open: (sessionId: string) => void;
}

/** An agent's picture with a dot for what it is doing: its seed's identicon, or the agent icon before it has a thread. */
const AgentAvatar = (h: LiveH, props: { readonly seed?: string | undefined; readonly state: AgentState; readonly size?: number }): Content =>
  h.span
    .class("agent-avatar")
    .attr("data-state", props.state)
    .children(
      props.seed ? Avatar(h, { seed: props.seed, size: props.size ?? 20 }) : h.span.class("agent-avatar-blank").children(AgentIcon(h)),
      h.span.class("agent-dot").attr("aria-hidden", "true"),
    );

interface AgentRowProps {
  readonly deps: Deps;
  readonly session?: SessionInfo | undefined;
  readonly title: string;
  readonly state: AgentState;
  readonly detail?: string | undefined;
  readonly time?: string | undefined;
  readonly stop?: (() => void) | undefined;
  /** Whether a stop of this agent runs now: Stop waits for it. */
  readonly stopping?: boolean | undefined;
}

/**
 * An agent as a row, as T3 Code shows one: its picture and state, its name (its thread's title) and how it is doing, a
 * line of what it said, its time, and a chevron; pressing it opens the agent's thread, where the person can read it
 * whole and write to it themselves. The pointer coming over it loads the thread ahead.
 */
const AgentRow = view<AgentRowProps>("AgentRow", (h, props, model) => {
  const now = latest(model, "props", props);
  const session = props.session;
  const stop = props.stop;
  return h.div
    .class("agent-row")
    .attr("data-state", props.state)
    .children(
      h.button
        .class("agent-open")
        .attrs({
          type: "button",
          "aria-label": `Open ${props.title}`,
          "aria-description": stateLabel[props.state],
          "data-tip": session === undefined ? props.title : `Open ${props.title}: read it whole, or write to it yourself`,
        })
        .prop("disabled", session === undefined)
        .on("click", () => (session === undefined ? undefined : (props.deps.open(session.id), undefined)))
        .onMount(
          ref<HTMLElement>((button) => {
            const preload = () => {
              const current = now();
              if (current.session !== undefined) current.deps.threads.preload(current.session.id);
            };
            button.addEventListener("pointerenter", preload);
            return () => button.removeEventListener("pointerenter", preload);
          }),
        )
        .children(
          AgentAvatar(h, { seed: session?.id, state: props.state, size: 22 }),
          h.span
            .class("agent-text")
            .children(
              h.span
                .class("agent-line")
                .children(h.span.class("agent-title tw:truncate").children(props.title), h.span.class("agent-state").children(stateLabel[props.state])),
              props.detail ? h.span.class("agent-detail tw:truncate").children(props.detail) : null,
            ),
          props.time ? h.span.class("agent-time").children(props.time) : null,
          session !== undefined ? h.span.class("agent-chevron").attr("aria-hidden", "true").children(ChevronIcon(h)) : null,
        ),
      stop
        ? h.button
            .class("icon-button agent-stop")
            .attrs({
              type: "button",
              "aria-label": `Stop ${props.title}`,
              "aria-busy": props.stopping ? "true" : undefined,
              "data-tip": props.stopping
                ? "Stopping…"
                : props.state === "queued"
                  ? "Stop it: it never starts, and its empty thread goes"
                  : "Stop it: its turn is cancelled",
            })
            .prop("disabled", props.stopping === true)
            .on("click", () => (stop(), undefined))
            .children(StopIcon(h))
        : null,
    );
});

/** The agents of a thread, with what each is doing and how each finished, kept current. */
const agentModel = (deps: Deps) => {
  const waits = () => deps.slots.list(ThreadWaits);
  /** How the open thread's agents finished, from its log. */
  const outcomes = memo(() => outcomesOf(deps.threads.branch()));
  const live = (session: SessionInfo) => ({ running: deps.threads.running().includes(session.id), waiting: waitingOn(waits(), session.id) });
  /** What `session` is doing: its thread's log says how it ended, else `told` (what a call's own result says). */
  const state = (session: SessionInfo, told?: AgentOutcome): AgentState => stateOf(session, live(session), outcomes().get(session.id) ?? told);
  const time = (session: SessionInfo, agentState: AgentState) => (isActive(agentState) ? elapsed(session.createdAt, deps.now()) : clock(session.updatedAt));
  const detail = (session: SessionInfo, agentState: AgentState, preview?: string) =>
    agentState === "queued"
      ? "Waiting for a slot"
      : agentState === "waiting"
        ? "Waiting on you: open it to answer"
        : isActive(agentState)
          ? undefined
          : plain(outcomes().get(session.id)?.preview ?? preview);
  return { outcomes, state, time, detail };
};

/** Avatars stacked, at most `STACKED` and then a count. */
const Stack = (h: LiveH, props: { readonly seeds: readonly string[]; readonly states: readonly AgentState[] }): Content =>
  h.span
    .class("agent-stack")
    .children(
      ...props.seeds.slice(0, STACKED).map((seed, at) => AgentAvatar(h, { seed, state: props.states[at] ?? "done", size: 20 })),
      props.seeds.length > STACKED ? h.span.class("agent-stack-more").children(`+${props.seeds.length - STACKED}`) : null,
    );

export default defineWebPlugin({
  id: "tools.delegate",
  styles,
  requires: { slots: Slots, threads: Threads, client: Client },
  setup: ({ slots, threads, client }, plugin) => {
    /** Ticks each second while an agent of the open thread works, for the times that count. */
    const anyWorking = () => childrenOf(threads.list(), threads.activeId()).some((session) => threads.running().includes(session.id));
    const now = createNow(1000, anyWorking);
    const open = plugin.action("open an agent's thread", (sessionId: string) => threads.select(sessionId));
    const deps: Deps = { threads, slots, now, open };
    const model = agentModel(deps);

    /** A delegating call's agent: named by its result, or found by its parent link while the call runs. */
    const callAgent = (call: Pick<ToolBodyProps, "id" | "args" | "result" | "state">) => {
      const details = callDetails(call.result?.details);
      const session =
        (details.sessionId === undefined ? undefined : threads.list().find((candidate) => candidate.id === details.sessionId)) ??
        agentOfCall(threads.list(), threads.activeId(), call.id);
      const asked = typeof call.args?.["prompt"] === "string" ? (call.args["prompt"] as string) : "";
      const named = typeof call.args?.["title"] === "string" ? (call.args["title"] as string).trim() : "";
      const title = session !== undefined ? sessionTitle(session) : (details.title ?? (named !== "" ? named : firstLine(asked) || "Agent"));
      const waiting = call.state === "running" || call.state === "queued";
      // How its thread heard it ended, which outlives the agent's thread (one dropped while it waited for a slot): for a
      // background call, whose own result says only that it started; a waited-on call's result is its own.
      const heard = details.sessionId === undefined ? undefined : model.outcomes().get(details.sessionId);
      const own = details.ended === "running" ? undefined : details.ended;
      // A call stopped or failed with no word of its agent: its turn went with it.
      const ended = own ?? heard?.ended ?? details.ended ?? (call.state === "interrupted" ? "cancelled" : call.state === "error" ? "error" : undefined);
      const current = session === undefined ? undefined : model.state(session, ended === undefined ? undefined : { ended, emptyAt: details.emptyAt });
      // While the call waits, an agent not at work has yet to start: it waits for a slot, or for its prompt.
      const state: AgentState = current === undefined ? (waiting ? "queued" : endedState(ended)) : waiting && !isActive(current) ? "queued" : current;
      return {
        session,
        title,
        state,
        // Only a background agent waits for a slot in the plugin's own work, where Stop can drop it.
        stoppable: session !== undefined && (state === "working" || state === "waiting" || (state === "queued" && details.background === true)),
        detail:
          session === undefined
            ? call.state === "error"
              ? plain(call.result?.content.find((part) => part.type === "text")?.text)
              : plain(heard?.preview)
            : model.detail(session, state, details.preview),
        time: session === undefined ? undefined : model.time(session, state),
      };
    };

    // The host half stops it as it is (`delegate.stop`); with no host half serving that (off, or delegations off), its
    // turn is cancelled. Each agent stops once at a time.
    const stops = createStops(client.channel.call);
    const stop = plugin.action("stop an agent", (sessionId: string) => stops.stop(sessionId));

    /** A delegating call where its display goes: the agent it started, as a row, kept current while it works. */
    const CallDisplay = view<ToolBodyProps>("CallDisplay", (h, props) => {
      const agent = callAgent(props);
      const session = agent.session;
      return AgentRow(h, {
        props: {
          deps,
          session,
          title: agent.title,
          state: agent.state,
          detail: agent.detail,
          time: agent.time,
          stop: agent.stoppable && session !== undefined ? () => stop(session.id) : undefined,
          stopping: session !== undefined && stops.stopping(session.id),
        },
      });
    });

    /** Several delegating calls in a row: one line for them all ("3 agents · 3 working"), which opens to each. */
    const CallsDisplay = view<ToolDisplaysProps>("CallsDisplay", (h, props, viewModel) => {
      const open = local(viewModel, "open", false);
      const agents = props.calls.map((call) => callAgent(call));
      const status = groupStatus(agents.map((agent) => agent.state));
      /** Done, and not all well: its line notes the failure as the chat's work lines do, with a dot. */
      const failed = !status.active && agents.some((agent) => agent.state === "failed");
      const since = Math.min(...agents.map((agent) => agent.session?.createdAt ?? Number.POSITIVE_INFINITY));
      const until = Math.max(...agents.map((agent) => agent.session?.updatedAt ?? 0));
      return h.div.class("agent-group").children(
        h.button
          .class("agent-group-head")
          .attrs({ type: "button", "aria-expanded": String(get(open)) })
          .on("click", () => (set(open, (was) => !was), undefined))
          .children(
            Stack(h, {
              seeds: agents.flatMap((agent) => (agent.session === undefined ? [] : [agent.session.id])),
              states: agents.map((agent) => agent.state),
            }),
            h.span
              .class("agent-text")
              .children(
                h.span.class("agent-title tw:truncate").children(agentsLabel(props.calls.length)),
                h.span.class("agent-group-status", status.active && "active", failed && "failed").children(status.label),
              ),
            h.span.class("agent-time").children(Number.isFinite(since) ? (status.active ? elapsed(since, now()) : elapsed(since, until)) : ""),
            h.span.class("agent-group-chevron").attr("aria-hidden", "true").children(ChevronIcon(h)),
          ),
        get(open) ? h.div.class("agent-group-rows").children(props.calls.map((call) => CallDisplay(h, { key: call.id, props: call }))) : null,
      );
    });

    /** A finished agent's notice, where its thread heard it: the agent as a row, finished, failed, or stopped. */
    const NoticeView = view<ContextViewProps>("NoticeView", (h, props) => {
      const heard = parseNotice(props.content);
      if (heard === undefined) return h.div.class("divider").children(props.display ?? firstLine(props.content));
      const id = heard.session;
      const session = id === undefined ? undefined : threads.list().find((candidate) => candidate.id === id);
      return AgentRow(h, {
        props: {
          deps,
          session,
          title: session === undefined ? heard.title : sessionTitle(session),
          state: endedState(heard.ended),
          detail: plain(heard.body),
          time: clock(props.at),
        },
      });
    });

    slots.add(ToolViews, {
      id: DELEGATE,
      icon: "agent",
      summary: (args) => {
        const title = typeof args?.["title"] === "string" ? args["title"] : undefined;
        const prompt = typeof args?.["prompt"] === "string" ? firstLine(args["prompt"]) : undefined;
        return title === undefined && prompt === undefined ? {} : { primary: title ?? prompt! };
      },
      streaming: "prompt",
      action: ["started", "agent", "agents"],
      live: true,
      display: CallDisplay,
      displays: CallsDisplay,
    });
    slots.add(ContextViews, { id: SOURCE, component: NoticeView });

    // Above the composer while the open thread's agents work: who, and for how long; each opens.
    slots.add(ComposerNotices, {
      id: "tools.delegate.working",
      order: 20,
      component: view("AgentsNotice", (h) => {
        const working = childrenOf(threads.list(), threads.activeId())
          .map((session) => ({ session, state: model.state(session) }))
          .filter((agent) => isActive(agent.state));
        if (working.length === 0) return null;
        const since = Math.min(...working.map((agent) => agent.session.createdAt));
        return h.div
          .class("agents-notice")
          .attr("role", "status")
          .children(
            h.span.class("agent-stack").children(
              working.slice(0, STACKED).map((agent) =>
                h.button
                  .key(agent.session.id)
                  .class("agent-stack-button")
                  .attrs({
                    type: "button",
                    "aria-label": `Open ${sessionTitle(agent.session)}`,
                    "data-tip": `${sessionTitle(agent.session)}: ${stateLabel[agent.state]}`,
                  })
                  .on("click", () => (open(agent.session.id), undefined))
                  .children(AgentAvatar(h, { seed: agent.session.id, state: agent.state, size: 18 })),
              ),
            ),
            h.span
              .class("agents-notice-text")
              .children(threads.busy() ? `${agentsLabel(working.length)} working` : `Waiting on ${agentsLabel(working.length)}`),
            h.span.class("agent-time").children(elapsed(since, now())),
          );
      }),
    });

    // An agent's thread says, before its title, which thread it works for: one press goes back.
    const back = plugin.action("open the parent thread", (sessionId: string) => threads.select(sessionId));
    slots.add(ThreadHeader, {
      id: "tools.delegate.parent",
      order: 5,
      side: "start",
      component: view("AgentParent", (h) => {
        const id = threads.active()?.parent?.sessionId;
        const parent = id === undefined ? undefined : threads.list().find((session) => session.id === id);
        if (parent === undefined) return null;
        return h.button
          .class("agent-crumb")
          .attrs({ type: "button", "data-tip": "The thread this agent works for" })
          .on("click", () => (back(parent.id), undefined))
          .children(
            Icon(h, { name: "arrow-left" }),
            h.span.class("agent-crumb-title tw:truncate").children(sessionTitle(parent)),
            h.span.class("agent-crumb-sep").attr("aria-hidden", "true").children("/"),
          );
      }),
    });
  },
});
