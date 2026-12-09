import { useState } from "react";
import { ClipboardCopy, Download } from "lucide-react";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";
import { Button } from "@notekeeper/web-ui";
import {
  formatAdrMarkdown,
  formatCatchupMarkdown,
  type ThreadSummary,
  type WorkingMemoryState,
} from "@notekeeper/domain/working-memory";
import { toast } from "sonner";

import { copyText, downloadText } from "@/lib/clipboard";
import { slugify } from "@/lib/memory-view";

const styles = stylex.create({
  bar: {
    position: "relative",
    display: "flex",
    gap: tokens.space2,
    padding: tokens.space3,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: "var(--border)",
    backgroundColor: "var(--background)",
  },
  grow: { flex: 1, minWidth: 0 },
  menu: {
    position: "absolute",
    insetInline: tokens.space3,
    bottom: "calc(100% + 4px)",
    zIndex: 20,
    display: "flex",
    flexDirection: "column",
    padding: tokens.space1,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--border)",
    borderRadius: tokens.radiusCard,
    backgroundColor: "var(--popover)",
    color: "var(--popover-foreground)",
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.35)",
  },
  item: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
    borderStyle: "none",
    borderWidth: 0,
    appearance: "none",
    borderRadius: tokens.radiusControl,
    color: "inherit",
    font: "inherit",
    fontSize: tokens.fontSizeBodySm,
    textAlign: "start",
    cursor: "pointer",
    backgroundColor: { default: "transparent", ":hover": "var(--accent)" },
    ":focus-visible": { outline: "2px solid var(--ring)" },
  },
});

interface Props {
  thread: ThreadSummary;
  state: WorkingMemoryState;
}

/** The two footer actions. Nothing here writes to git: copy and download only. */
export function ExportActions({ thread, state }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);

  async function copy(text: string, done: string) {
    setMenuOpen(false);
    if (await copyText(text)) toast.success(done);
    else toast.error("Could not copy. Download it instead.");
  }

  return (
    <div {...stylex.props(styles.bar)}>
      <Button
        style={styles.grow}
        onClick={async () => {
          const ok = await copyText(formatCatchupMarkdown(thread, state));
          if (ok) toast.success("Catchup copied. Paste it into your next agent.");
          else toast.error("Could not copy. Use Export MD / ADR and download it instead.");
        }}
      >
        <ClipboardCopy size={16} aria-hidden /> Copy Catchup
      </Button>
      <Button
        variant="outline"
        style={styles.grow}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((value) => !value)}
      >
        <Download size={16} aria-hidden /> Export MD / ADR
      </Button>
      {menuOpen && (
        <div {...stylex.props(styles.menu)} role="menu" aria-label="Export">
          <button
            type="button"
            role="menuitem"
            {...stylex.props(styles.item)}
            onClick={() => copy(formatAdrMarkdown(thread, state), "ADR copied.")}
          >
            Copy as ADR
          </button>
          <button
            type="button"
            role="menuitem"
            {...stylex.props(styles.item)}
            onClick={() => {
              setMenuOpen(false);
              downloadText(`adr-${slugify(thread.title)}.md`, formatAdrMarkdown(thread, state));
            }}
          >
            Download ADR (.md)
          </button>
          <button
            type="button"
            role="menuitem"
            {...stylex.props(styles.item)}
            onClick={() => {
              setMenuOpen(false);
              downloadText(
                `catchup-${slugify(thread.title)}.md`,
                formatCatchupMarkdown(thread, state),
              );
            }}
          >
            Download memory (.md)
          </button>
        </div>
      )}
    </div>
  );
}
