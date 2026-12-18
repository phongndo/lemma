import { SignInPaste } from "@lemma/credentials/web";
import { Settings } from "@lemma/settings";
import { McpChannels } from "@lemma/mcp";
import type { Exposure, McpAuthStatus, McpServerChange, McpServerConfig, McpServerStatus, McpState, McpToolInfo } from "@lemma/mcp";
import { Client, defineWebPlugin, get, local, memo, Notify, set, ownSignal, Slots, view } from "@lemma/web";
import type { Accessor, Content, LiveH, LiveModel, State } from "@lemma/web";
import {
  AlertIcon,
  ChevronDownIcon,
  ConfirmDelete,
  CopyButton,
  ExternalIcon,
  HammerIcon,
  ImageIcon,
  PencilIcon,
  Picture,
  PlusIcon,
  PuzzleIcon,
  QuestionIcon,
  RefreshIcon,
  Segmented,
  Spinner,
  SvgDrop,
  svgSource,
  Toggle,
  XIcon,
} from "@lemma/look";
import { errorMessage } from "@lemma/contracts";
import { plural } from "@lemma/web/format";
import { createNow } from "@lemma/web/now";
import { createOps } from "@lemma/web/ops";
import { addMcpCommand } from "./command.ts";
import { EXPOSURES, LABELS, TOOL_EXPOSURES } from "./exposures.ts";
import { draftOf, entryOf, parsePasted, isImageAddress } from "./form.ts";
import type { Rows, ServerDraft } from "./form.ts";
import { statusOf } from "./items.ts";
import type { ServerItem } from "./items.ts";
import { addIntegrationsPage } from "./page.ts";
import styles from "./mcp.css?inline";
import pageStyles from "./page.css?inline";

const STATES: Readonly<Record<McpServerStatus["state"], string>> = {
  connected: "Connected",
  connecting: "Connecting…",
  failed: "Failed",
  "needs-sign-in": "Needs sign-in",
  off: "Off",
};

const EXAMPLE = `{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]
    }
  }
}`;

/** What a plugin's handle gives these views: its actions, which report a failure as its own. */
interface PluginHandle {
  readonly action: <Args extends readonly unknown[]>(name: string, fn: (...args: Args) => unknown) => (...args: Args) => void;
}

interface Actions {
  readonly state: () => McpState | undefined;
  readonly reconnect: (server: string) => Promise<void>;
  readonly configure: (server: string, change: McpServerChange) => Promise<void>;
  /** Writes the server's whole entry, or removes it. */
  readonly put: (server: string, entry: McpServerConfig | null) => Promise<void>;
  readonly signIn: (server: string) => Promise<{ readonly url: string }>;
  readonly finishSignIn: (server: string, address: string) => Promise<void>;
  readonly cancelSignIn: (server: string) => Promise<void>;
  readonly signOut: (server: string) => Promise<void>;
}

/**
 * "in 40s", "in 4m": how long until `inMs` from when the host said it has passed, counted on this page's own clock from
 * when it arrived, since the host's may differ; `now` is a clock that ticks each second while one shows.
 */
const Countdown = view<{ readonly inMs: number; readonly now: Accessor<number> }>("Countdown", (_h, props, model) => {
  // When the host's `inMs` arrived, on this page's clock: taken anew when it changes, without drawing again.
  const arrived = get(local(model, "arrived", () => ({ inMs: props.inMs, at: Date.now() + props.inMs })));
  if (arrived.inMs !== props.inMs) Object.assign(arrived, { inMs: props.inMs, at: Date.now() + props.inMs });
  const seconds = Math.max(0, Math.ceil((arrived.at - props.now()) / 1000));
  return seconds === 0 ? "now" : seconds < 90 ? `in ${seconds}s` : `in ${Math.round(seconds / 60)}m`;
});

/** What went wrong with a server or its sign-in, as the host says it. */
const Warning = (h: LiveH, message: string) => h.div.class("callout callout-warn mcp-error").children(AlertIcon(h), h.span(message));

/** A form's save: none, one under way, or what the last failed with, which the form shows rather than a toast. */
type Save = { readonly _tag: "Idle" } | { readonly _tag: "Saving" } | { readonly _tag: "Failed"; readonly error: string };

const saveOf = (model: LiveModel, key: string): State<Save> => local<Save>(model, key, { _tag: "Idle" });

/**
 * Runs a form's `work` as the plugin's action `what`, keeping its progress and failure in `into`. A form sent again
 * while it saves (a second Enter before the button is disabled) waits for that save rather than writing twice.
 */
const makeSave = (plugin: PluginHandle, what: string) =>
  plugin.action(what, async (into: State<Save>, work: () => Promise<void>) => {
    if (get(into)._tag === "Saving") return;
    set(into, { _tag: "Saving" });
    try {
      await work();
      set(into, { _tag: "Idle" });
    } catch (cause) {
      set(into, { _tag: "Failed", error: errorMessage(cause) });
    }
  });

/** A server's switch: the turn under way shows, and a failed one is said while the server is not as it asked. */
interface Switches {
  readonly enabled: (server: McpServerStatus) => boolean;
  readonly failed: (server: McpServerStatus) => { readonly on: boolean; readonly error: string } | undefined;
  readonly turn: (server: string, enabled: boolean) => void;
}

/** Everything the views draw with: the host's actions, the plugin's, and the clock a countdown reads. */
interface Context {
  readonly actions: Actions;
  readonly now: Accessor<number>;
  readonly signIn: (server: string) => void;
  readonly cancelSignIn: (server: string) => void;
  readonly signOut: (server: string) => void;
  readonly reconnect: (server: string) => void;
  readonly remove: (server: string, close: () => void) => void;
  readonly switches: Switches;
  readonly setExposure: (server: string, value: string) => void;
  readonly setToolExposure: (server: string, tool: string, value: string) => void;
  readonly saveServer: (into: State<Save>, work: () => Promise<void>) => void;
  readonly addPasted: (into: State<Save>, work: () => Promise<void>) => void;
}

/**
 * Signing in to a remote server that asks: a button while it has no sign-in, the page to approve on (here, or in a
 * browser anywhere, with the address it lands on pasted back) while one waits, and signing out once it has one.
 */
const SignInSection = (h: LiveH, context: Context, server: string, auth: McpAuthStatus) => {
  const { actions } = context;
  let body: Content;
  if (auth.state === "signing-in") {
    const url = auth.url;
    body = url
      ? [
          h.p.class("mcp-sign-in-lead").children("Open this page in a browser and approve access. Lemma finishes signing in on its own."),
          h.div
            .class("mcp-target")
            .children(h.code.class("integration-code").attr("title", url).children(url), CopyButton(h, { text: url, label: "Copy link" })),
          h.div.class("integration-actions").children(
            h.a
              .class("button small button-primary")
              .attrs({ href: url, target: "_blank", rel: "noopener noreferrer" })
              .children("Open in browser ", ExternalIcon(h)),
            h.button
              .attr("type", "button")
              .class("button small")
              .on("click", () => (context.cancelSignIn(server), undefined))
              .children("Cancel"),
          ),
          h.p.class("mcp-waiting").attr("role", "status").children(Spinner(h), h.span("Waiting for you to approve in the browser")),
          SignInPaste(h, {
            props: {
              class: "mcp-paste",
              placeholder: "http://localhost:…/callback?code=…",
              submit: (address: string) => actions.finishSignIn(server, address),
            },
          }),
        ]
      : h.p.class("mcp-waiting").attr("role", "status").children(Spinner(h), h.span("Finding where to sign in…"));
  } else if (auth.state === "signed-in")
    body = [
      h.p.class("mcp-sign-in-lead").children("Signed in. Lemma renews the sign-in on its own while the server allows it."),
      h.div.class("integration-actions").children(
        h.button
          .attr("type", "button")
          .class("button small")
          .on("click", () => (context.signIn(server), undefined))
          .children("Sign in again"),
        h.button
          .attr("type", "button")
          .class("button small")
          .on("click", () => (context.signOut(server), undefined))
          .children("Sign out"),
      ),
    ];
  else if (auth.state === "signed-out")
    body = [
      h.p.class("mcp-sign-in-lead").children(`${server} asks you to sign in before Lemma can use its tools.`),
      h.div.class("integration-actions").children(
        h.button
          .attr("type", "button")
          .class("button small button-primary")
          .on("click", () => (context.signIn(server), undefined))
          .children("Sign in"),
      ),
    ];
  else body = null;
  return h.section.class("integration-section mcp-sign-in").children(h.h3("Sign-in"), body, auth.error ? Warning(h, auth.error) : null);
};

/**
 * A tool and how it reaches the model: its own exposure, or by default its server's, unless a pattern or the plugin
 * adding the server decides it, which it says.
 */
const ToolRow = (h: LiveH, context: Context, server: string, tool: McpToolInfo) => {
  /** What decides it when it has no exposure of its own: a pattern, or the plugin (which names it). */
  const rule = tool.own === undefined ? tool.rule : undefined;
  return h.li
    .key(tool.name)
    .class("mcp-tool")
    .children(
      h.span
        .class("mcp-tool-info")
        .children(
          h.code.class("mcp-tool-name").children(tool.name),
          tool.description ? h.span.class("mcp-tool-description tw:truncate").children(tool.description) : null,
          rule
            ? h.span.class("mcp-tool-rule").children(`${LABELS[tool.exposure]}, set by `, rule === tool.name ? "the plugin adding the server" : h.code(rule))
            : null,
        ),
      Segmented(h, {
        label: `How ${tool.name} reaches the model`,
        value: tool.own ?? "default",
        options: TOOL_EXPOSURES,
        onChange: (value: string) => context.setToolExposure(server, tool.name, value),
      }),
    );
};

/** Name and value rows (environment variables, headers): a row to add, and a remove button on each. */
const RowsEditor = (
  h: LiveH,
  props: {
    readonly label: string;
    readonly rows: Rows;
    readonly onChange: (rows: Rows) => void;
    readonly namePlaceholder: string;
    readonly valuePlaceholder: string;
  },
) => {
  const change = (index: number, patch: Partial<Rows[number]>) => props.onChange(props.rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  return h.div.class("integration-field").children(
    h.span.class("mcp-field-head").children(
      props.label,
      h.button
        .class("icon-button")
        .attrs({ type: "button", "aria-label": `Add to ${props.label}`, "data-tip": "Add" })
        .on("click", () => (props.onChange([...props.rows, { name: "", value: "" }]), undefined))
        .children(PlusIcon(h)),
    ),
    ...props.rows.map((row, index) =>
      h.div
        .key(`row-${index}`)
        .class("integration-kv")
        .children(
          h.input
            .class("field")
            .attrs({ "aria-label": `${props.label}: name`, placeholder: props.namePlaceholder, spellcheck: "false" })
            .prop("value", row.name)
            .on("input", ({ value }) => (change(index, { name: value }), undefined)),
          h.input
            .class("field")
            .attrs({ "aria-label": `${props.label}: value`, placeholder: props.valuePlaceholder, spellcheck: "false" })
            .prop("value", row.value)
            .on("input", ({ value }) => (change(index, { value }), undefined)),
          h.button
            .class("icon-button")
            .attrs({ type: "button", "aria-label": `Remove ${row.name || "row"}`, "data-tip": "Remove" })
            .on("click", () => (props.onChange(props.rows.filter((_, i) => i !== index)), undefined))
            .children(XIcon(h)),
        ),
    ),
  );
};

/**
 * A server's icon: an SVG file of the user's (picked, or dropped on the tile), written into its entry, or an image's
 * address; empty, the one the server declares.
 */
const IconField = view<{ readonly value: string; readonly onChange: (icon: string) => void }>("IconField", (h, props, model) => {
  const problem = local<string | undefined>(model, "problem", undefined);
  const icon = props.value.trim();
  const change = (next: string) => {
    set(problem, undefined);
    props.onChange(next);
  };
  const message = get(problem);
  return h.div.class("integration-field").children(
    h.span("Icon"),
    h.div.class("mcp-icon-field").children(
      SvgDrop(h, {
        class: isImageAddress(icon) ? "mcp-icon-drop" : "mcp-icon-drop empty",
        label: "Choose an SVG file for its icon",
        tip: "Choose an SVG, or drop one here",
        onSvg: (svg) => change(svgSource(svg)),
        onProblem: (next) => set(problem, next),
        children: Picture(h, { src: isImageAddress(icon) ? icon : undefined, fallback: ImageIcon(h) }),
      }),
      // An image written into the entry, whole, is shown by the tile, not as its address.
      icon.startsWith("data:") && isImageAddress(icon)
        ? h.span.class("mcp-icon-file").children("An image of your own")
        : h.input
            .class("field")
            .attrs({ placeholder: "https://example.com/icon.svg", "aria-label": "Icon address", spellcheck: "false" })
            .prop("value", props.value)
            .on("input", ({ value }) => (change(value), undefined)),
      icon !== ""
        ? h.button
            .class("icon-button")
            .attrs({ type: "button", "aria-label": "Remove the icon", "data-tip": "Remove" })
            .on("click", () => (change(""), undefined))
            .children(XIcon(h))
        : null,
    ),
    message ? h.span.class("integration-error").children(message) : null,
  );
});

interface ServerFormProps {
  readonly context: Context;
  /** What is filled in: its owner's, so it outlives the form (switching to pasted JSON and back). */
  readonly draft: State<ServerDraft>;
  readonly naming: boolean;
  readonly submitLabel: string;
  readonly submit: (draft: ServerDraft) => Promise<void>;
  readonly cancel: () => void;
  readonly base?: McpServerConfig;
}

/** A server's entry as a form: its name (only while adding), how it is reached, and a description for the model. */
const ServerForm = view<ServerFormProps>("ServerForm", (h, props, model) => {
  const { draft } = props;
  const saving = saveOf(model, "save");
  const current = get(draft);
  const update = (patch: Partial<ServerDraft>) => set(draft, (now) => ({ ...now, ...patch }));
  const save = () =>
    props.context.saveServer(saving, async () => {
      const made = entryOf(get(draft), props.base);
      if ("error" in made) throw new Error(made.error);
      await props.submit(get(draft));
    });
  const saved = get(saving);
  const error = saved._tag === "Failed" ? saved.error : undefined;
  const busy = saved._tag === "Saving";
  return h.form
    .class("mcp-form")
    .on("submit", () => (save(), undefined))
    .children(
      props.naming
        ? h.label.class("integration-field").children(
            h.span("Name"),
            h.input
              .class("field")
              .attrs({ placeholder: "github", spellcheck: "false", "data-autofocus": "" })
              .prop("value", current.name)
              .on("input", ({ value }) => (update({ name: value }), undefined)),
          )
        : null,
      Segmented(h, {
        label: "How it is reached",
        value: current.transport,
        options: [
          { value: "stdio", label: "Local command" },
          { value: "http", label: "Remote URL" },
        ],
        onChange: (transport) => update({ transport }),
      }),
      ...(current.transport === "stdio"
        ? [
            h.label.class("integration-field").children(
              h.span("Command"),
              h.input
                .class("field")
                .attrs({ placeholder: "npx -y @modelcontextprotocol/server-filesystem .", spellcheck: "false" })
                .prop("value", current.command)
                .on("input", ({ value }) => (update({ command: value }), undefined)),
            ),
            RowsEditor(h, {
              label: "Environment",
              rows: current.env,
              onChange: (env) => update({ env }),
              namePlaceholder: "GITHUB_TOKEN",
              valuePlaceholder: "${GITHUB_TOKEN}",
            }),
          ]
        : [
            h.label.class("integration-field").children(
              h.span("URL"),
              h.input
                .class("field")
                .attrs({ placeholder: "https://example.com/mcp", spellcheck: "false" })
                .prop("value", current.url)
                .on("input", ({ value }) => (update({ url: value }), undefined)),
            ),
            RowsEditor(h, {
              label: "Headers",
              rows: current.headers,
              onChange: (headers) => update({ headers }),
              namePlaceholder: "Authorization",
              valuePlaceholder: "Bearer ${TOKEN}",
            }),
          ]),
      h.label.class("integration-field").children(
        h.span("Description"),
        h.input
          .class("field")
          .attr("placeholder", "What it offers, for the model")
          .prop("value", current.description)
          .on("input", ({ value }) => (update({ description: value }), undefined)),
      ),
      IconField(h, { props: { value: current.icon ?? "", onChange: (icon) => update({ icon }) } }),
      error ? h.p.class("integration-error").children(error) : null,
      h.div.class("integration-buttons").children(
        h.button
          .attr("type", "button")
          .class("button")
          .on("click", () => (props.cancel(), undefined))
          .children("Cancel"),
        h.button
          .attr("type", "submit")
          .class("button button-primary")
          .disabled(busy)
          .children(busy ? "Saving…" : props.submitLabel),
      ),
    );
});

/** Adding a server: by its form, or by pasting another client's JSON. */
const AddServer = view<{ readonly context: Context; readonly added: (id: string) => void; readonly cancel: () => void }>("AddServer", (h, props, model) => {
  const { actions } = props.context;
  const mode = local<"form" | "json">(model, "mode", "form");
  const text = local(model, "text", "");
  const name = local(model, "name", "");
  const draft = local(model, "draft", () => draftOf("", undefined));
  const paste = saveOf(model, "paste");
  const parsed = get(text).trim() === "" ? undefined : parsePasted(get(text), get(name).trim());
  const one = parsed !== undefined && "error" in parsed && parsed.error === "This is one server: give it a name";
  const servers = parsed !== undefined && "servers" in parsed ? parsed.servers : undefined;
  const problem = parsed !== undefined && "error" in parsed ? parsed.error : undefined;
  const taken = (server: string) => actions.state()?.servers.some((existing) => existing.name === server && existing.sourceKind === "file") === true;
  const addPasted = () =>
    props.context.addPasted(paste, async () => {
      if (servers === undefined) return;
      for (const server of servers) await actions.put(server.name, server.entry);
      props.added(servers[0]!.name);
    });
  const pasted = get(paste);
  const pasteError = pasted._tag === "Failed" ? pasted.error : undefined;
  const adding = pasted._tag === "Saving";
  return h.div.class("mcp-add").children(
    Segmented(h, {
      label: "How to add it",
      value: get(mode),
      options: [
        { value: "form", label: "Fill in" },
        { value: "json", label: "Paste JSON" },
      ],
      onChange: (value) => set(mode, value),
    }),
    get(mode) === "form"
      ? ServerForm(h, {
          props: {
            context: props.context,
            draft,
            naming: true,
            submitLabel: "Add server",
            cancel: props.cancel,
            submit: async (draft) => {
              if (taken(draft.name)) throw new Error(`You have a server named ${draft.name}: pick another name, or edit that one`);
              const made = entryOf(draft);
              if ("error" in made) throw new Error(made.error);
              await actions.put(draft.name, made.entry);
              props.added(draft.name);
            },
          },
        })
      : h.div.class("mcp-form").children(
          h.label.class("integration-field").children(
            h.span("JSON"),
            h.textarea
              .class("field")
              .attrs({ rows: "9", placeholder: EXAMPLE, spellcheck: "false", "data-autofocus": "" })
              .prop("value", get(text))
              .on("input", ({ value }) => (set(text, value), undefined)),
          ),
          one
            ? h.label.class("integration-field").children(
                h.span("Name"),
                h.input
                  .class("field")
                  .attrs({ placeholder: "github", spellcheck: "false" })
                  .prop("value", get(name))
                  .on("input", ({ value }) => (set(name, value), undefined)),
              )
            : null,
          servers === undefined
            ? null
            : h.p
                .class("integration-hint")
                .children(
                  "Adds ",
                  ...servers.flatMap((server, index) => [
                    index > 0 ? ", " : null,
                    h.code(server.name),
                    taken(server.name) ? " (replacing the one you have)" : null,
                  ]),
                  ".",
                ),
          !one && problem ? h.p.class("integration-error").children(problem) : null,
          pasteError ? h.p.class("integration-error").children(pasteError) : null,
          h.div.class("integration-buttons").children(
            h.button
              .attr("type", "button")
              .class("button")
              .on("click", () => (props.cancel(), undefined))
              .children("Cancel"),
            h.button
              .attr("type", "button")
              .class("button button-primary")
              .disabled(adding || servers === undefined)
              .on("click", () => (addPasted(), undefined))
              .children(adding ? "Adding…" : "Add"),
          ),
        ),
  );
});

/** One server's details: its state, why it failed, how it is reached, its tools, and editing or removing it. */
const ServerDetail = view<{ readonly context: Context; readonly id: string; readonly close: () => void }>("ServerDetail", (h, props, model) => {
  const { context } = props;
  const editing = local(model, "editing", false);
  const draft = local(model, "draft", () => draftOf(props.id, undefined));
  const toolsOpen = local(model, "toolsOpen", false);
  const server = context.actions.state()?.servers.find((candidate) => candidate.name === props.id);
  if (server === undefined) return null;
  const turnFailed = context.switches.failed(server);
  const reached = server.tools.filter((tool) => tool.exposure !== "hidden").length;
  const title = server.server?.title ?? server.server?.name;
  const tip = "Code mode keeps them out of the model's tool list until it searches for them; Direct lists them like a built-in tool";
  return h.div
    .class("mcp-detail")
    .attr("data-state", server.state)
    .children(
      h.header.class("integration-head").children(
        h.span
          .class("integration-icon")
          .attr("aria-hidden", "true")
          .children(Picture(h, { src: server.icon, dark: server.iconDark, fallback: HammerIcon(h) })),
        h.div
          .class("integration-head-text")
          .children(
            h.h2(server.name, server.server?.version ? h.code.class("integration-version").children(`v${server.server.version}`) : null),
            h.span
              .class("muted small")
              .children(
                server.auth?.state === "signing-in" ? "Signing in…" : STATES[server.state],
                ...(server.retryIn !== undefined ? [" · retrying ", Countdown(h, { props: { inMs: server.retryIn, now: context.now } })] : []),
                server.state === "connected" ? ` · ${plural(reached, "tool")}` : null,
                title ? ` · ${title}` : null,
              ),
          ),
        h.div.class("integration-actions").children(
          server.sourceKind === "plugin"
            ? h.span
                .class("mcp-source")
                .attrs({ role: "img", "aria-label": `Added by ${server.source}`, "data-tip": `Added by ${server.source}` })
                .children(PuzzleIcon(h))
            : null,
          server.enabled && server.state !== "connecting"
            ? h.button
                .class("icon-button")
                .attrs({ type: "button", "aria-label": `Reconnect ${server.name}`, "data-tip": "Reconnect" })
                .on("click", () => (context.reconnect(server.name), undefined))
                .children(RefreshIcon(h))
            : null,
          server.sourceKind === "file" && server.entry !== undefined && !get(editing)
            ? h.button
                .class("icon-button")
                .attrs({ type: "button", "aria-label": `Edit ${server.name}`, "data-tip": "Edit" })
                .on("click", () => (set(draft, draftOf(server.name, server.entry)), set(editing, true), undefined))
                .children(PencilIcon(h))
            : null,
          server.sourceKind === "file"
            ? ConfirmDelete(h, { label: `Delete ${server.name}`, tip: "Delete from mcp.json", onConfirm: () => context.remove(props.id, props.close) })
            : null,
          Toggle(h, {
            label: `${server.name} on`,
            checked: context.switches.enabled(server),
            onChange: (enabled) => context.switches.turn(server.name, enabled),
          }),
        ),
      ),
      server.description ? h.p.class("mcp-server-description").children(server.description) : null,
      turnFailed ? Warning(h, `Could not turn it ${turnFailed.on ? "on" : "off"}: ${turnFailed.error}`) : null,
      server.error ? Warning(h, server.error) : null,
      server.stderr !== undefined && server.state === "failed"
        ? h.details.class("mcp-stderr").children(h.summary("What it printed"), h.pre(server.stderr))
        : null,
      server.enabled && server.auth ? SignInSection(h, context, server.name, server.auth) : null,
      h.section.class("integration-section").children(
        h.h3("Connection"),
        get(editing) && server.entry !== undefined
          ? ServerForm(h, {
              props: {
                context,
                draft,
                naming: false,
                base: server.entry,
                submitLabel: "Save",
                cancel: () => set(editing, false),
                submit: async (draft) => {
                  const made = entryOf(draft, server.entry);
                  if ("error" in made) throw new Error(made.error);
                  await context.actions.put(server.name, made.entry);
                  set(editing, false);
                },
              },
            })
          : h.div.class("mcp-target").children(h.code.class("integration-code").children(server.target), CopyButton(h, { text: server.target, label: "Copy" })),
      ),
      server.enabled
        ? h.section.class("integration-section").children(
            h.h3
              .class("mcp-section-head")
              .children("Tools", h.span.class("mcp-help").attrs({ role: "img", "aria-label": tip, "data-tip": tip }).children(QuestionIcon(h))),
            Segmented(h, {
              label: `How ${server.name}'s tools reach the model`,
              value: server.exposure,
              options: EXPOSURES,
              onChange: (value: string) => context.setExposure(server.name, value),
            }),
            server.tools.length > 0
              ? h.div(
                  h.button
                    .class("button small mcp-tools-toggle")
                    .attrs({ type: "button", "aria-expanded": String(get(toolsOpen)) })
                    .on("click", () => (set(toolsOpen, (open) => !open), undefined))
                    .children(plural(server.tools.length, "tool"), ChevronDownIcon(h)),
                )
              : null,
            get(toolsOpen) ? h.ul.class("mcp-tools").children(server.tools.map((tool) => ToolRow(h, context, server.name, tool))) : null,
          )
        : null,
    );
});

/**
 * The web half of `mcp.servers`: Settings › Integrations, every server with its state and switch, its details (why it
 * failed, how it is reached, its tools and how they reach the model), editing and removing it, and adding one by a form
 * or by pasting another client's JSON, written to the user's `mcp.json`; and `/mcp` in the prompt. It runs while the
 * host half does.
 */
export default defineWebPlugin({
  id: "mcp.servers",
  requires: { slots: Slots, client: Client, notify: Notify, settings: Settings },
  styles: `${pageStyles}\n${styles}`,
  setup: ({ slots, client, notify, settings }, plugin) => {
    const [state, setState] = ownSignal<McpState | undefined>(undefined);
    // The state when subscribed, and again after every change: a server connecting, failing, or the file edited.
    plugin.onCleanup(client.follow(McpChannels.changes, undefined, setState));
    const reported = <A>(what: string, work: () => Promise<A>) =>
      work().catch((error: unknown) => {
        notify.report(error, what);
        throw error;
      });
    const actions: Actions = {
      state,
      reconnect: (server) => reported(`Reconnecting ${server}`, () => client.channel.call(McpChannels.reconnect, { server })),
      configure: (server, change) => reported(`Changing ${server}`, () => client.channel.call(McpChannels.configure, { server, change })),
      put: (server, entry) => client.channel.call(McpChannels.put, { server, entry }),
      signIn: (server) => reported(`Signing in to ${server}`, () => client.channel.call(McpChannels.signIn, { server })),
      // Its failure (a wrong address) is the paste field's to show.
      finishSignIn: (server, address) => client.channel.call(McpChannels.finishSignIn, { server, address }),
      cancelSignIn: (server) => reported(`Stopping the sign-in to ${server}`, () => client.channel.call(McpChannels.cancelSignIn, { server })),
      signOut: (server) => reported(`Signing out of ${server}`, () => client.channel.call(McpChannels.signOut, { server })),
    };
    // Each server's switch turns one turn at a time, the turn asked last showing until it ends. A failed turn is said
    // by the server's row and details, rather than a toast, while the server is not as it asked.
    const turns = createOps<string, boolean>();
    const switches: Switches = {
      enabled: (server) => {
        const turn = turns.of(server.name);
        return turn?._tag === "Running" ? turn.value : server.enabled;
      },
      failed: (server) => {
        const turn = turns.of(server.name);
        return turn?._tag === "Failed" && turn.value !== server.enabled ? { on: turn.value, error: errorMessage(turn.error) } : undefined;
      },
      turn: (server, enabled) =>
        void turns.run(server, enabled, () => client.channel.call(McpChannels.configure, { server, change: { enabled } })).catch(() => {}),
    };
    const items = memo((): readonly ServerItem[] =>
      (state()?.servers ?? []).map((server) => ({
        id: server.name,
        title: server.name,
        ...(server.server?.version === undefined ? {} : { version: server.server.version }),
        ...(server.icon === undefined ? {} : { icon: server.icon }),
        ...(server.iconDark === undefined ? {} : { iconDark: server.iconDark }),
        status: switches.failed(server) === undefined ? statusOf(server) : { tone: "error", text: `Could not turn it ${server.enabled ? "off" : "on"}` },
        enabled: switches.enabled(server),
        setEnabled: (enabled) => switches.turn(server.name, enabled),
        keywords: `mcp server ${server.target} ${server.description ?? ""} ${server.tools.map((tool) => tool.name).join(" ")}`,
      })),
    );
    const context: Context = {
      actions,
      // Ticks while a server waits to retry, which a countdown shows.
      now: createNow(1000, () => state()?.servers.some((server) => server.retryIn !== undefined) === true),
      signIn: plugin.action("sign in", (server: string) => actions.signIn(server)),
      cancelSignIn: plugin.action("cancel sign-in", (server: string) => actions.cancelSignIn(server)),
      signOut: plugin.action("sign out", (server: string) => actions.signOut(server)),
      reconnect: plugin.action("reconnect", (server: string) => actions.reconnect(server)),
      remove: plugin.action("remove server", async (server: string, close: () => void) => {
        await actions.put(server, null);
        close();
      }),
      switches,
      setExposure: plugin.action("set exposure", (server: string, value: string) => actions.configure(server, { exposure: value as Exposure })),
      setToolExposure: plugin.action("set tool exposure", (server: string, tool: string, value: string) =>
        actions.configure(server, { tools: { [tool]: value === "default" ? null : (value as Exposure) } }),
      ),
      saveServer: makeSave(plugin, "save server"),
      addPasted: makeSave(plugin, "add pasted servers"),
    };
    addIntegrationsPage(slots, settings, {
      items,
      loaded: () => state() !== undefined,
      problem: () => {
        const error = state()?.fileError;
        return error === undefined ? undefined : `${state()!.file}: ${error}`;
      },
      detail: (h, props) => ServerDetail(h, { key: props.id, props: { ...props, context } }),
      add: (h, props) => AddServer(h, { props: { ...props, context } }),
    });
    addMcpCommand(slots, client, notify, state);
  },
});
