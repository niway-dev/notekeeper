import { useMemo, useState } from "react";
import { useQueries } from "convex/react";
import { Search } from "lucide-react";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";
import { Input } from "@notekeeper/web-ui";

import { getWithMemoryRef, type ThreadDoc, type ThreadWithMemory } from "@/lib/api";
import { useToken } from "@/lib/convex-provider";
import { relativeTime, useNow } from "@/lib/time";
import { MetaPill } from "./MetaPill";
import { SettingsMenu } from "./SettingsMenu";

const styles = stylex.create({
  rail: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
    height: "100%",
    borderInlineEndWidth: 1,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: "var(--border)",
    backgroundColor: "var(--sidebar)",
  },
  top: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space2,
    padding: tokens.space3,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
  },
  brand: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    fontFamily: "var(--nk-serif)",
    fontSize: tokens.fontSizeTitle3,
    fontWeight: tokens.fontWeightSemibold,
  },
  searchWrap: { position: "relative" },
  searchIcon: {
    position: "absolute",
    insetInlineStart: tokens.space3,
    top: "50%",
    transform: "translateY(-50%)",
    color: "var(--muted-foreground)",
    pointerEvents: "none",
  },
  searchInput: { paddingInlineStart: tokens.space8 },
  filters: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: tokens.space2 },
  select: {
    minWidth: 0,
    height: "32px",
    paddingInline: tokens.space2,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--border)",
    borderRadius: tokens.radiusControl,
    backgroundColor: "var(--card)",
    color: "var(--foreground)",
    font: "inherit",
    fontSize: tokens.fontSizeCaption,
    ":focus-visible": { outline: "2px solid var(--ring)" },
  },
  segment: {
    display: "flex",
    padding: "2px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--border)",
    borderRadius: tokens.radiusControl,
    backgroundColor: "var(--card)",
  },
  segBtn: {
    flex: 1,
    height: "26px",
    borderStyle: "none",
    borderWidth: 0,
    appearance: "none",
    borderRadius: "6px",
    backgroundColor: "transparent",
    color: "var(--muted-foreground)",
    font: "inherit",
    fontSize: tokens.fontSizeCaption,
    cursor: "pointer",
  },
  segBtnOn: { backgroundColor: "var(--accent)", color: "var(--foreground)" },
  list: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    margin: 0,
    padding: tokens.space2,
    listStyle: "none",
    display: "flex",
    flexDirection: "column",
    gap: tokens.space1,
  },
  row: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space1,
    width: "100%",
    minWidth: 0,
    padding: tokens.space3,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: tokens.radiusControl,
    color: "inherit",
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
    backgroundColor: { default: "transparent", ":hover": "var(--accent)" },
    ":focus-visible": { outline: "2px solid var(--ring)" },
  },
  rowOn: { borderColor: "var(--primary)", backgroundColor: "var(--card)" },
  rowTitle: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeBodySm,
    fontWeight: tokens.fontWeightSemibold,
  },
  rowBrief: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: "var(--muted-foreground)",
    fontFamily: "var(--nk-serif)",
    fontSize: tokens.fontSizeCaption,
  },
  rowMeta: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
    color: "var(--muted-foreground)",
    fontFamily: "var(--nk-mono)",
    fontSize: tokens.fontSizeMicro,
  },
  spacer: { marginInlineStart: "auto", flexShrink: 0 },
  empty: {
    margin: tokens.space4,
    color: "var(--muted-foreground)",
    fontSize: tokens.fontSizeBodySm,
  },
});

interface Props {
  threads: readonly ThreadDoc[];
  selectedId: string | null;
  onSelect: (canonicalThreadId: string) => void;
  search: string;
  onSearch: (value: string) => void;
  archived: boolean;
  onArchived: (value: boolean) => void;
}

/** Rows show how many questions are open and decisions confirmed; the list query has no counts. */
const COUNT_LIMIT = 50;

function useThreadCounts(threads: readonly ThreadDoc[]) {
  const token = useToken();
  // `useQueries` re-subscribes whenever this object changes identity, so it must be memoized.
  const ids = threads.slice(0, COUNT_LIMIT).map((thread) => thread.canonicalThreadId);
  const idKey = ids.join("\n");
  const queries = useMemo(() => {
    const next: Record<string, { query: typeof getWithMemoryRef; args: object }> = {};
    for (const id of idKey === "" ? [] : idKey.split("\n")) {
      next[id] = { query: getWithMemoryRef, args: { token, canonicalThreadId: id } };
    }
    return next;
  }, [idKey, token]);
  const results = useQueries(queries as never) as Record<string, unknown>;
  const counts: Record<string, { questions: number; decisions: number }> = {};
  for (const [id, result] of Object.entries(results)) {
    if (result === undefined || result === null || result instanceof Error) continue;
    const { items } = result as ThreadWithMemory;
    counts[id] = {
      questions: items.filter((i) => i.kind === "open_question" && i.status === "open").length,
      decisions: items.filter((i) => i.kind === "decision" && i.status === "confirmed").length,
    };
  }
  return counts;
}

function distinct(values: string[]): string[] {
  return [...new Set(values)].sort();
}

/** Dashboard left rail: search, repo / machine / source filters, active-archived and the rows. */
export function ThreadRail({
  threads,
  selectedId,
  onSelect,
  search,
  onSearch,
  archived,
  onArchived,
}: Props) {
  const now = useNow(15000);
  const [repo, setRepo] = useState("");
  const [machine, setMachine] = useState("");
  const [source, setSource] = useState("");

  const repos = useMemo(() => distinct(threads.map((t) => t.repoKey)), [threads]);
  const machines = useMemo(() => distinct(threads.map((t) => t.machineId)), [threads]);
  const sources = useMemo(() => distinct(threads.map((t) => t.source)), [threads]);
  const shown = threads.filter(
    (t) =>
      (repo === "" || t.repoKey === repo) &&
      (machine === "" || t.machineId === machine) &&
      (source === "" || t.source === source),
  );

  const counts = useThreadCounts(shown);

  return (
    <nav {...stylex.props(styles.rail)} aria-label="Threads">
      <div {...stylex.props(styles.top)}>
        <div {...stylex.props(styles.brand)}>
          Notekeeper
          <SettingsMenu />
        </div>
        <div {...stylex.props(styles.searchWrap)}>
          <Search size={14} aria-hidden {...stylex.props(styles.searchIcon)} />
          <Input
            type="search"
            aria-label="Search threads"
            placeholder="Search titles and briefs"
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            style={styles.searchInput}
          />
        </div>
        <div {...stylex.props(styles.filters)}>
          <select
            {...stylex.props(styles.select)}
            aria-label="Filter by repo"
            value={repo}
            onChange={(event) => setRepo(event.target.value)}
          >
            <option value="">All repos</option>
            {repos.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
          <select
            {...stylex.props(styles.select)}
            aria-label="Filter by machine"
            value={machine}
            onChange={(event) => setMachine(event.target.value)}
          >
            <option value="">All machines</option>
            {machines.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
          <select
            {...stylex.props(styles.select)}
            aria-label="Filter by source"
            value={source}
            onChange={(event) => setSource(event.target.value)}
          >
            <option value="">All sources</option>
            {sources.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
          <div {...stylex.props(styles.segment)} role="group" aria-label="Thread state">
            {[false, true].map((value) => (
              <button
                key={String(value)}
                type="button"
                aria-pressed={archived === value}
                {...stylex.props(styles.segBtn, archived === value && styles.segBtnOn)}
                onClick={() => onArchived(value)}
              >
                {value ? "Archived" : "Active"}
              </button>
            ))}
          </div>
        </div>
      </div>
      {shown.length === 0 ? (
        <p {...stylex.props(styles.empty)}>No threads match these filters.</p>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {shown.map((thread) => {
            const count = counts[thread.canonicalThreadId];
            const on = thread.canonicalThreadId === selectedId;
            return (
              <li key={thread.canonicalThreadId}>
                <button
                  type="button"
                  aria-current={on ? "true" : undefined}
                  {...stylex.props(styles.row, on && styles.rowOn)}
                  onClick={() => onSelect(thread.canonicalThreadId)}
                >
                  <span {...stylex.props(styles.rowTitle)}>{thread.title}</span>
                  <span {...stylex.props(styles.rowBrief)}>
                    {thread.brief.trim() === "" ? "No brief yet" : thread.brief}
                  </span>
                  <span {...stylex.props(styles.rowMeta)}>
                    {count !== undefined && (
                      <>
                        <span title="Open questions">{count.questions} open</span>
                        <span title="Confirmed decisions">{count.decisions} decided</span>
                      </>
                    )}
                    <MetaPill>{thread.machineId}</MetaPill>
                    <span {...stylex.props(styles.spacer)}>
                      {relativeTime(thread.updatedAt, now)}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </nav>
  );
}
