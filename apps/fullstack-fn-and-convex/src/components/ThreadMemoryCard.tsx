import type { ReactNode } from "react";
import { GitBranch, Monitor, RefreshCw } from "lucide-react";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";
import { Button, Checkbox } from "@notekeeper/web-ui";
import type { MemoryItem } from "@notekeeper/domain/working-memory";

import type { ThreadWithMemory } from "@/lib/api";
import { groupItems, toState, toSummary } from "@/lib/memory-view";
import { relativeTime, useNow } from "@/lib/time";
import { useMemoryActions } from "@/lib/use-memory-actions";
import { DecisionRow, EditedMark } from "./DecisionRow";
import { ExportActions } from "./ExportActions";
import { InlineEditableBrief } from "./InlineEditableBrief";
import { MetaPill } from "./MetaPill";

const spin = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});

const styles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
    gap: tokens.space3,
    padding: tokens.space3,
  },
  header: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space2,
    paddingInline: tokens.space1,
  },
  title: {
    margin: 0,
    fontFamily: "var(--nk-serif)",
    fontSize: tokens.fontSizeTitle2,
    lineHeight: tokens.lineHeightTitle2,
    fontWeight: tokens.fontWeightSemibold,
    overflowWrap: "anywhere",
  },
  pills: { display: "flex", flexWrap: "wrap", gap: tokens.space1, minWidth: 0 },
  freshness: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    color: "var(--muted-foreground)",
    fontFamily: "var(--nk-mono)",
    fontSize: tokens.fontSizeMicro,
  },
  spinning: {
    animationName: spin,
    animationDuration: "1s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space2,
    minWidth: 0,
    padding: tokens.space4,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--border)",
    borderRadius: tokens.radiusCard,
    backgroundColor: "var(--card)",
    color: "var(--card-foreground)",
  },
  brief: {
    borderInlineStartWidth: 3,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: "var(--primary)",
  },
  heading: {
    display: "flex",
    alignItems: "baseline",
    gap: tokens.space2,
    margin: 0,
    fontSize: tokens.fontSizeBodySm,
    fontWeight: tokens.fontWeightSemibold,
    lineHeight: "1.3",
  },
  count: {
    fontFamily: "var(--nk-mono)",
    fontSize: tokens.fontSizeMicro,
    fontWeight: tokens.fontWeightRegular,
    color: "var(--muted-foreground)",
  },
  list: { listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column" },
  empty: { margin: 0, color: "var(--muted-foreground)", fontSize: tokens.fontSizeBodySm },
  item: {
    display: "flex",
    alignItems: "flex-start",
    gap: tokens.space2,
    minWidth: 0,
    paddingBlock: tokens.space2,
  },
  itemText: {
    flex: 1,
    minWidth: 0,
    fontSize: tokens.fontSizeBodySm,
    lineHeight: "1.5",
    overflowWrap: "anywhere",
  },
  done: { textDecoration: "line-through", color: "var(--muted-foreground)" },
  parkedSummary: {
    cursor: "pointer",
    fontSize: tokens.fontSizeBodySm,
    fontWeight: tokens.fontWeightSemibold,
    listStyle: "none",
  },
});

function Section({
  title,
  count,
  extra,
  children,
}: {
  title: string;
  count?: number;
  extra?: StyleXStyles;
  children: ReactNode;
}) {
  return (
    <section {...stylex.props(styles.section, extra)} aria-label={title}>
      <h2 {...stylex.props(styles.heading)}>
        {title}
        {count !== undefined && <span {...stylex.props(styles.count)}>{count}</span>}
      </h2>
      {children}
    </section>
  );
}

function ItemText({ item, done = false }: { item: MemoryItem; done?: boolean }) {
  return (
    <>
      <span {...stylex.props(styles.itemText, done && styles.done)}>{item.text}</span>
      {item.editedByHuman && <EditedMark />}
    </>
  );
}

/**
 * One thread's working memory: header, brief, decisions, open questions, next steps and parked
 * topics, with the two export actions pinned to the bottom. The sidebar and the dashboard render
 * this same component.
 */
export function ThreadMemoryCard({ data }: { data: ThreadWithMemory }) {
  const { thread, items } = data;
  const { edit, refresh } = useMemoryActions(thread.canonicalThreadId);
  const now = useNow();
  const groups = groupItems(items);
  const decisionCount = groups.proposed.length + groups.confirmed.length;
  const refreshPending =
    thread.refreshRequestedAt !== undefined && thread.refreshRequestedAt > thread.updatedAt;

  return (
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.scroll)}>
        <header {...stylex.props(styles.header)}>
          <h1 {...stylex.props(styles.title)}>{thread.title}</h1>
          <div {...stylex.props(styles.pills)}>
            <MetaPill>{thread.repoKey}</MetaPill>
            {thread.branch !== undefined && (
              <MetaPill icon={<GitBranch size={11} aria-hidden />}>{thread.branch}</MetaPill>
            )}
            <MetaPill icon={<Monitor size={11} aria-hidden />}>
              {thread.source} / {thread.machineId}
            </MetaPill>
          </div>
          <div {...stylex.props(styles.freshness)}>
            <span>updated {relativeTime(thread.updatedAt, now)}</span>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Refresh"
              title={refreshPending ? "Refresh requested" : "Ask the machine to refresh"}
              onClick={refresh}
            >
              <RefreshCw
                size={13}
                {...stylex.props(refreshPending && styles.spinning)}
                aria-hidden
              />
            </Button>
            {refreshPending && <span>refresh requested</span>}
          </div>
        </header>

        <Section title="Where we left off" extra={styles.brief}>
          <InlineEditableBrief
            brief={thread.brief}
            editedByHuman={thread.briefEditedByHuman === true}
            onSave={(brief) => edit({ type: "setBrief", brief })}
          />
        </Section>

        <Section title="Decisions" count={decisionCount}>
          {decisionCount === 0 ? (
            <p {...stylex.props(styles.empty)}>
              No decisions yet. They show up as the thread settles them.
            </p>
          ) : (
            <ul {...stylex.props(styles.list)}>
              {[...groups.proposed, ...groups.confirmed].map((item) => (
                <DecisionRow
                  key={item.id}
                  item={item}
                  onConfirm={(itemId) => edit({ type: "confirmDecision", itemId })}
                  onDismiss={(itemId) => edit({ type: "remove", itemId })}
                />
              ))}
            </ul>
          )}
        </Section>

        <Section title="Open questions" count={groups.questions.length}>
          {groups.questions.length === 0 ? (
            <p {...stylex.props(styles.empty)}>Nothing is blocking this thread.</p>
          ) : (
            <ul {...stylex.props(styles.list)}>
              {groups.questions.map((item) => (
                <li key={item.id} {...stylex.props(styles.item)}>
                  <ItemText item={item} />
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => edit({ type: "resolve", itemId: item.id })}
                  >
                    Mark resolved
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Next steps" count={groups.steps.filter((s) => s.status !== "done").length}>
          {groups.steps.length === 0 ? (
            <p {...stylex.props(styles.empty)}>No next steps recorded.</p>
          ) : (
            <ul {...stylex.props(styles.list)}>
              {groups.steps.map((item) => {
                const done = item.status === "done";
                return (
                  <li key={item.id} {...stylex.props(styles.item)}>
                    <Checkbox
                      id={`step-${item.id}`}
                      checked={done}
                      aria-label={item.text}
                      onCheckedChange={(checked) =>
                        edit(
                          checked
                            ? { type: "resolve", itemId: item.id }
                            : { type: "edit", itemId: item.id, status: "pending" },
                        )
                      }
                    />
                    <ItemText item={item} done={done} />
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        {groups.parked.length > 0 && (
          <details {...stylex.props(styles.section)}>
            <summary {...stylex.props(styles.parkedSummary)}>
              Parked topics <span {...stylex.props(styles.count)}>{groups.parked.length}</span>
            </summary>
            <ul {...stylex.props(styles.list)}>
              {groups.parked.map((item) => (
                <li key={item.id} {...stylex.props(styles.item)}>
                  <ItemText item={item} />
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <ExportActions thread={toSummary(thread)} state={toState(thread, items)} />
    </div>
  );
}
