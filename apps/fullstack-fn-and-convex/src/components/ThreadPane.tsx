import { useQuery } from "convex/react";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";
import { Skeleton } from "@notekeeper/web-ui";

import { getWithMemoryRef } from "@/lib/api";
import { useToken } from "@/lib/convex-provider";
import { ThreadMemoryCard } from "./ThreadMemoryCard";

const styles = stylex.create({
  message: {
    margin: tokens.space6,
    color: "var(--muted-foreground)",
    fontSize: tokens.fontSizeBodySm,
  },
  skTitle: { height: "28px" },
  skBrief: { height: "96px" },
  skList: { height: "160px" },
  loading: { display: "flex", flexDirection: "column", gap: tokens.space3, padding: tokens.space3 },
});

/** Loads one thread with its memory (live) and renders the shared card. */
export function ThreadPane({ canonicalThreadId }: { canonicalThreadId: string | null }) {
  const token = useToken();
  const data = useQuery(
    getWithMemoryRef,
    canonicalThreadId === null ? "skip" : { token, canonicalThreadId },
  );

  if (canonicalThreadId === null) {
    return (
      <p {...stylex.props(styles.message)}>
        No threads yet. Run <code>notekeeper up</code> on a machine to start syncing.
      </p>
    );
  }
  if (data === undefined) {
    return (
      <div {...stylex.props(styles.loading)} aria-busy="true">
        <Skeleton style={styles.skTitle} />
        <Skeleton style={styles.skBrief} />
        <Skeleton style={styles.skList} />
      </div>
    );
  }
  if (data === null) return <p {...stylex.props(styles.message)}>That thread was not found.</p>;
  return <ThreadMemoryCard key={data.thread.canonicalThreadId} data={data} />;
}
