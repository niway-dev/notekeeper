import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";

const styles = stylex.create({
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space1,
    minWidth: 0,
    maxWidth: "100%",
    paddingBlock: "1px",
    paddingInline: tokens.space2,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--border)",
    borderRadius: tokens.radiusControl,
    backgroundColor: "var(--muted)",
    color: "var(--muted-foreground)",
    fontFamily: "var(--nk-mono)",
    fontSize: tokens.fontSizeMicro,
    lineHeight: "1.5",
  },
  text: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

/** Monospaced metadata chip for repo, branch, machine and source. */
export function MetaPill({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <span {...stylex.props(styles.pill)}>
      {icon}
      <span {...stylex.props(styles.text)}>{children}</span>
    </span>
  );
}
