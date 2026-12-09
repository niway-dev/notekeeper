import { ChevronDown } from "lucide-react";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";

import type { ThreadDoc } from "@/lib/api";

const styles = stylex.create({
  wrap: {
    position: "relative",
    flex: 1,
    minWidth: 0,
  },
  select: {
    appearance: "none",
    width: "100%",
    minWidth: 0,
    height: "36px",
    paddingInlineStart: tokens.space3,
    paddingInlineEnd: tokens.space7,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--border)",
    borderRadius: tokens.radiusControl,
    backgroundColor: "var(--card)",
    color: "var(--foreground)",
    font: "inherit",
    fontSize: tokens.fontSizeBodySm,
    textOverflow: "ellipsis",
    cursor: "pointer",
    ":focus-visible": { outline: "2px solid var(--ring)", outlineOffset: "1px" },
  },
  chevron: {
    position: "absolute",
    insetInlineEnd: tokens.space3,
    top: "50%",
    transform: "translateY(-50%)",
    pointerEvents: "none",
    color: "var(--muted-foreground)",
  },
});

interface Props {
  threads: readonly ThreadDoc[];
  value: string | null;
  onChange: (canonicalThreadId: string) => void;
}

/** Thread dropdown, grouped by repo. Native `<select>`: accessible and cheap at 360px. */
export function ThreadSwitcher({ threads, value, onChange }: Props) {
  const repos = [...new Set(threads.map((thread) => thread.repoKey))];
  return (
    <div {...stylex.props(styles.wrap)}>
      <select
        {...stylex.props(styles.select)}
        aria-label="Switch thread"
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value)}
      >
        {value === null && <option value="">No threads</option>}
        {repos.map((repo) => (
          <optgroup key={repo} label={repo}>
            {threads
              .filter((thread) => thread.repoKey === repo)
              .map((thread) => (
                <option key={thread.canonicalThreadId} value={thread.canonicalThreadId}>
                  {thread.title}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
      <ChevronDown size={16} aria-hidden {...stylex.props(styles.chevron)} />
    </div>
  );
}
