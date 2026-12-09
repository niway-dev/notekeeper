import { useEffect, useRef, useState } from "react";
import { Lock } from "lucide-react";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";
import { Button, Textarea } from "@notekeeper/web-ui";
import { MAX_BRIEF_TEXT } from "@notekeeper/domain/working-memory";

const styles = stylex.create({
  view: {
    display: "block",
    width: "100%",
    margin: 0,
    padding: 0,
    borderStyle: "none",
    borderWidth: 0,
    appearance: "none",
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    textAlign: "start",
    cursor: "text",
    borderRadius: tokens.radiusControl,
    ":focus-visible": { outline: "2px solid var(--ring)", outlineOffset: "3px" },
  },
  text: {
    margin: 0,
    fontFamily: "var(--nk-serif)",
    fontSize: tokens.fontSizeTitle3,
    lineHeight: "1.55",
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
  },
  empty: {
    color: "var(--muted-foreground)",
    fontStyle: "italic",
  },
  hint: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space1,
    marginTop: tokens.space2,
    color: "var(--muted-foreground)",
    fontSize: tokens.fontSizeCaption,
  },
  editor: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space2,
  },
  area: {
    fontFamily: "var(--nk-serif)",
    fontSize: tokens.fontSizeBody,
    minHeight: "112px",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
  },
  count: {
    marginInlineStart: "auto",
    fontFamily: "var(--nk-mono)",
    fontSize: tokens.fontSizeMicro,
    color: "var(--muted-foreground)",
  },
});

interface Props {
  brief: string;
  editedByHuman: boolean;
  onSave: (brief: string) => void;
}

/** The brief as prose. Click to edit; saving marks it as edited by a human. */
export function InlineEditableBrief({ brief, editedByHuman, onSave }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(brief);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!editing) setDraft(brief);
  }, [brief, editing]);

  useEffect(() => {
    if (editing) area.current?.focus();
  }, [editing]);

  function save() {
    const next = draft.trim();
    setEditing(false);
    if (next !== brief.trim()) onSave(next);
  }

  if (!editing) {
    return (
      <div>
        <button
          type="button"
          {...stylex.props(styles.view)}
          aria-label="Edit brief"
          onClick={() => setEditing(true)}
        >
          <p {...stylex.props(styles.text, brief.trim() === "" && styles.empty)}>
            {brief.trim() === "" ? "No brief yet. Click to write one." : brief}
          </p>
        </button>
        {editedByHuman && (
          <span {...stylex.props(styles.hint)} aria-label="Brief edited by you">
            <Lock size={12} aria-hidden /> Edited by you, so automatic updates leave it alone
          </span>
        )}
      </div>
    );
  }

  return (
    <div {...stylex.props(styles.editor)}>
      <Textarea
        ref={area}
        aria-label="Brief"
        value={draft}
        maxLength={MAX_BRIEF_TEXT}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setDraft(brief);
            setEditing(false);
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) save();
        }}
        style={styles.area}
      />
      <div {...stylex.props(styles.actions)}>
        <Button size="sm" onClick={save}>
          Save brief
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setDraft(brief);
            setEditing(false);
          }}
        >
          Cancel
        </Button>
        <span {...stylex.props(styles.count)}>
          {draft.length}/{MAX_BRIEF_TEXT}
        </span>
      </div>
    </div>
  );
}
