import type { ConnectionStatus } from "@lemma/client";
import type { Accessor, Content, LiveH } from "@lemma/web";
import { AlertIcon, CopyButton } from "@lemma/look";

/** The connection's state as a dot and a label; compact, the label is its tooltip. */
export const ConnectionBadge = (
  h: LiveH,
  props: { readonly status: ConnectionStatus; readonly now: Accessor<number>; readonly compact?: boolean },
): Content => {
  const label = (() => {
    const status = props.status;
    switch (status.state) {
      case "connected":
        return "Connected";
      case "closed":
        return "Disconnected";
      case "connecting":
      case "reconnecting": {
        const verb = status.state === "connecting" ? "Connecting" : "Reconnecting";
        const wait = status.retryAt === undefined ? 0 : Math.ceil((status.retryAt - props.now()) / 1_000);
        return wait > 1 ? `${verb} in ${wait}s` : `${verb}…`;
      }
    }
  })();
  return h.span
    .class(`connection connection-${props.status.state}${props.compact ? " connection-compact" : ""}`)
    .attrs({
      role: "status",
      "data-tip": props.compact ? (props.status.error === undefined ? label : `${label}: ${props.status.error}`) : props.status.error,
    })
    .children(
      h.span.class("connection-dot").attr("aria-hidden", "true"),
      // Compact, the label is hidden rather than left out: a live region announces its text, not an aria-label.
      h.span.class(props.compact === true && "connection-hidden").children(label),
    );
};

/** Sits above the composer while the host is unreachable, since nothing can be sent until it's back. */
export const ConnectionNotice = (h: LiveH, props: { readonly status: Accessor<ConnectionStatus>; readonly now: Accessor<number> }): Content => {
  const status = props.status();
  const unreachable = status.state === "connecting" && status.attempts >= 2;
  if (status.state !== "reconnecting" && !unreachable) return null;
  return h.div
    .class("callout callout-warn composer-callout connection-notice")
    .attr("role", unreachable ? "alert" : "status")
    .children(
      AlertIcon(h),
      h.div
        .class("callout-text")
        .children(
          h.span(unreachable ? "Can't reach the host." : "Connection to the host lost."),
          unreachable
            ? h.span.class("connection-notice-help").children("Is it running? Open the link it printed — the page needs its ", h.code("?token="), ".")
            : null,
          status.error ? h.code.class("callout-detail").children(status.error) : null,
        ),
      ConnectionBadge(h, { status, now: props.now }),
      status.error ? CopyButton(h, { text: `Can't reach the host: ${status.error}`, label: "Copy error" }) : null,
    );
};
