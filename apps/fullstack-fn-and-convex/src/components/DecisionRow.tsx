import { useState } from "react";
import { Check, ChevronRight, Lock } from "lucide-react";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";
import { Button } from "@notekeeper/web-ui";
import type { MemoryItem } from "@notekeeper/domain/working-memory";

const styles = stylex.create({
  row: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    minWidth: 0,
  },
  head: {
    display: "flex",
    alignItems: "flex-start",
    gap: tokens.space2,
    width: "100%",
    margin: 0,
    paddingBlock: tokens.space2,
    paddingInline: 0,
    borderStyle: "none",
    borderWidth: 0,
    appearance: "none",
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
    borderRadius: tokens.radiusControl,
    ":focus-visible": { outline: "2px solid var(--ring)", outlineOffset: "2px" },
  },
  chevron: {
    flexShrink: 0,
    marginTop: "3px",
    color: "var(--muted-foreground)",
    transitionProperty: "transform",
    transitionDuration: "120ms",
  },
  chevronOpen: { transform: "rotate(90deg)" },
  text: {
    flex: 1,
    minWidth: 0,
    fontSize: tokens.fontSizeBodySm,
    lineHeight: "1.5",
    overflowWrap: "anywhere",
  },
  confirmedBadge: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    width: "18px",
    height: "18px",
    marginTop: "2px",
    borderRadius: tokens.radiusPill,
    backgroundColor: "var(--nk-ok)",
    color: "var(--background)",
  },
  lock: {
    display: "inline-flex",
    flexShrink: 0,
    marginTop: "3px",
    color: "var(--muted-foreground)",
  },
  proposedPill: {
    display: "inline-block",
    marginBottom: tokens.space1,
    paddingBlock: "1px",
    paddingInline: tokens.space2,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "var(--nk-warn-line)",
    borderRadius: tokens.radiusPill,
    backgroundColor: "var(--nk-warn-bg)",
    color: "var(--nk-warn)",
    fontFamily: "var(--nk-mono)",
    fontSize: tokens.fontSizeMicro,
    lineHeight: "1.5",
  },
  detail: {
    marginBlock: 0,
    marginInlineStart: tokens.space5,
    marginInlineEnd: 0,
    paddingBottom: tokens.space2,
    display: "flex",
    flexDirection: "column",
    gap: tokens.space2,
  },
  quote: {
    margin: 0,
    paddingInlineStart: tokens.space3,
    borderInlineStartWidth: 2,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: "var(--border)",
    color: "var(--muted-foreground)",
    fontFamily: "var(--nk-serif)",
    fontSize: tokens.fontSizeBodySm,
    lineHeight: "1.55",
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
  },
  ref: {
    fontFamily: "var(--nk-mono)",
    fontSize: tokens.fontSizeMicro,
    color: "var(--muted-foreground)",
    overflowWrap: "anywhere",
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.space2,
    marginInlineStart: tokens.space5,
    paddingBottom: tokens.space2,
  },
});

/** Lock icon shown on any item a human edited: the extractor will not change it. */
export function EditedMark() {
  return (
    <span
      {...stylex.props(styles.lock)}
      role="img"
      aria-label="Edited by you"
      title="Edited by you, so automatic updates leave it alone"
    >
      <Lock size={13} aria-hidden />
    </span>
  );
}

interface Props {
  item: MemoryItem;
  onConfirm: (itemId: string) => void;
  onDismiss: (itemId: string) => void;
}

/** One decision. Confirmed shows a solid check; proposed waits for Confirm or Dismiss. */
export function DecisionRow({ item, onConfirm, onDismiss }: Props) {
  const [open, setOpen] = useState(false);
  const proposed = item.status === "proposed";
  const { quote, messageId, turnOrdinal } = item.sourceRef;
  const byHuman = messageId === "human";

  return (
    <li {...stylex.props(styles.row)} data-testid={`decision-${item.id}`}>
      <button
        type="button"
        {...stylex.props(styles.head)}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRight
          size={14}
          aria-hidden
          {...stylex.props(styles.chevron, open && styles.chevronOpen)}
        />
        {!proposed && (
          <span {...stylex.props(styles.confirmedBadge)} role="img" aria-label="Confirmed">
            <Check size={12} strokeWidth={3} aria-hidden />
          </span>
        )}
        <span {...stylex.props(styles.text)}>
          {proposed && <span {...stylex.props(styles.proposedPill)}>awaiting your OK</span>}
          {proposed && <br />}
          {item.text}
        </span>
        {item.editedByHuman && <EditedMark />}
      </button>
      {open && (
        <div {...stylex.props(styles.detail)}>
          {quote === "" ? (
            <span {...stylex.props(styles.ref)}>
              {byHuman ? "Added by you, no source quote." : "No source quote was recorded."}
            </span>
          ) : (
            <blockquote {...stylex.props(styles.quote)}>{quote}</blockquote>
          )}
          {!byHuman && (
            <span {...stylex.props(styles.ref)}>
              message {messageId}
              {turnOrdinal === undefined ? "" : ` / turn ${turnOrdinal}`}
            </span>
          )}
        </div>
      )}
      {proposed && (
        <div {...stylex.props(styles.actions)}>
          <Button size="sm" onClick={() => onConfirm(item.id)}>
            Confirm
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onDismiss(item.id)}>
            Dismiss
          </Button>
        </div>
      )}
    </li>
  );
}
