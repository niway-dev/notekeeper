import type { ThreadSource } from "./ids";
import type { MemoryItem, WorkingMemoryState } from "./memory";

/** The thread facts a formatter prints next to the working memory. */
export interface ThreadSummary {
  title: string;
  canonicalThreadId: string;
  source: ThreadSource;
  repoKey: string;
  branch: string | null;
  machineId?: string;
}

const EDITED_MARK = " _(edited by human)_";

/** Orders by creation time, then by id, so the output never depends on insertion order. */
function byCreation(a: MemoryItem, b: MemoryItem): number {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

function select(state: WorkingMemoryState, keep: (item: MemoryItem) => boolean): MemoryItem[] {
  return state.items.filter(keep).sort(byCreation);
}

/** Collapses whitespace so a multi-line item still prints as one Markdown list line. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function itemLine(item: MemoryItem): string {
  return `- ${oneLine(item.text)}${item.editedByHuman ? EDITED_MARK : ""}`;
}

function metadataLine(thread: ThreadSummary): string {
  const parts = [`Thread: \`${thread.canonicalThreadId}\``, `Repo: \`${thread.repoKey}\``];
  if (thread.branch !== null) parts.push(`Branch: \`${thread.branch}\``);
  parts.push(`Source: ${thread.source}`);
  if (thread.machineId !== undefined) parts.push(`Machine: \`${thread.machineId}\``);
  return parts.join(" | ");
}

/** Renders a verbatim quote as a Markdown blockquote, keeping its line breaks. */
function quoteLines(quote: string): string[] {
  if (quote === "") return ["> _(no quote recorded)_"];
  return quote.split("\n").map((line) => `> ${line}`.trimEnd());
}

function section(heading: string, body: string[]): string[] {
  return [`## ${heading}`, "", ...body, ""];
}

/**
 * A paste-ready handoff for a coding agent on any machine. Sections with no
 * content are omitted, and superseded decisions are never printed.
 */
export function formatCatchupMarkdown(thread: ThreadSummary, state: WorkingMemoryState): string {
  const brief = oneLine(state.brief);
  const confirmed = select(state, (i) => i.kind === "decision" && i.status === "confirmed");
  const proposed = select(state, (i) => i.kind === "decision" && i.status === "proposed");
  const questions = select(state, (i) => i.kind === "open_question" && i.status === "open");
  const steps = select(state, (i) => i.kind === "next_step" && i.status === "pending");
  const parked = select(state, (i) => i.kind === "parked_topic" && i.status === "parked");

  const lines: string[] = [`# Context: ${thread.title}`, "", metadataLine(thread), ""];
  const sections: Array<[string, string[]]> = [
    ["Where we left off", brief === "" ? [] : [brief]],
    ["Confirmed decisions", confirmed.map(itemLine)],
    ["Proposed (not confirmed)", proposed.map(itemLine)],
    ["Open questions", questions.map(itemLine)],
    ["Next steps", steps.map(itemLine)],
    ["Parked", parked.map(itemLine)],
  ];
  for (const [heading, body] of sections) {
    if (body.length > 0) lines.push(...section(heading, body));
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * An ADR-flavored record: confirmed decisions with their verbatim source quotes,
 * plus the superseded and proposed alternatives. Status and Consequences are
 * always present; the other sections are omitted when empty.
 */
export function formatAdrMarkdown(thread: ThreadSummary, state: WorkingMemoryState): string {
  const confirmed = select(state, (i) => i.kind === "decision" && i.status === "confirmed");
  const alternatives = select(
    state,
    (i) => i.kind === "decision" && (i.status === "superseded" || i.status === "proposed"),
  );
  const brief = oneLine(state.brief);
  const status = confirmed.length > 0 ? "Accepted" : "Proposed";

  const lines: string[] = [
    `# ADR: ${thread.title}`,
    "",
    `Status: ${status}`,
    "",
    metadataLine(thread),
    "",
  ];

  if (brief !== "") lines.push(...section("Context", [brief]));

  if (confirmed.length > 0) {
    const decisionBody: string[] = [];
    confirmed.forEach((item, index) => {
      const edited = item.editedByHuman ? EDITED_MARK : "";
      decisionBody.push(`### ${index + 1}. ${oneLine(item.text)}${edited}`, "");
      decisionBody.push(...quoteLines(item.sourceRef.quote), "");
      decisionBody.push(`Source: message \`${item.sourceRef.messageId}\``, "");
    });
    lines.push("## Decision", "", ...decisionBody);
  }

  if (alternatives.length > 0) {
    const alternativeBody = alternatives.map((item) => {
      const label = item.status === "superseded" ? "Superseded" : "Proposed";
      const edited = item.editedByHuman ? EDITED_MARK : "";
      return `- ${label}: ${oneLine(item.text)}${edited} (source: \`${item.sourceRef.messageId}\`)`;
    });
    lines.push(...section("Alternatives and superseded", alternativeBody));
  }

  lines.push("## Consequences", "", "_To be recorded once the decision is implemented._", "");
  return `${lines.join("\n").trimEnd()}\n`;
}
