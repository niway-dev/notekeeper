import { describe, expect, it } from "vitest";
import { formatAdrMarkdown, formatCatchupMarkdown, type ThreadSummary } from "./format";
import { emptyWorkingMemory, type MemoryItem, type WorkingMemoryState } from "./memory";

const THREAD: ThreadSummary = {
  title: "Stage 4 web app",
  canonicalThreadId: "t3code:abc",
  source: "t3code",
  repoKey: "github.com/niway-dev/notekeeper",
  branch: "feat/04",
  machineId: "laptop",
};

function item(
  overrides: Partial<MemoryItem> & Pick<MemoryItem, "id" | "kind" | "status">,
): MemoryItem {
  return {
    text: `text ${overrides.id}`,
    sourceRef: { messageId: `m-${overrides.id}`, quote: `quote ${overrides.id}` },
    editedByHuman: false,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function stateWith(items: MemoryItem[], brief = ""): WorkingMemoryState {
  return { ...emptyWorkingMemory("t3code:abc", 1), brief, items, stateVersion: 1 };
}

const MIXED_ITEMS: MemoryItem[] = [
  item({
    id: "d2",
    kind: "decision",
    status: "confirmed",
    text: "Use Convex as the backend",
    sourceRef: { messageId: "m2", quote: "Let's use Convex." },
    createdAt: 20,
  }),
  item({
    id: "d1",
    kind: "decision",
    status: "confirmed",
    text: "Sidebar is 320-420px",
    sourceRef: { messageId: "m1", quote: "Sidebar width 360px.\nKeep it narrow." },
    editedByHuman: true,
    createdAt: 10,
  }),
  item({
    id: "d3",
    kind: "decision",
    status: "proposed",
    text: "Ship CSS modules",
    sourceRef: { messageId: "m3", quote: "maybe CSS modules" },
    createdAt: 30,
  }),
  item({
    id: "d0",
    kind: "decision",
    status: "superseded",
    text: "Use Postgres",
    sourceRef: { messageId: "m0", quote: "use postgres" },
    createdAt: 5,
  }),
  item({
    id: "q1",
    kind: "open_question",
    status: "open",
    text: "Who owns the token?",
    createdAt: 40,
  }),
  item({
    id: "q2",
    kind: "open_question",
    status: "resolved",
    text: "Old question",
    createdAt: 41,
  }),
  item({
    id: "s1",
    kind: "next_step",
    status: "pending",
    text: "Write the connection form",
    createdAt: 50,
  }),
  item({ id: "s2", kind: "next_step", status: "done", text: "Scaffold app", createdAt: 51 }),
  item({ id: "p1", kind: "parked_topic", status: "parked", text: "Terminal TUI", createdAt: 60 }),
  item({ id: "p2", kind: "parked_topic", status: "revisited", text: "Old topic", createdAt: 61 }),
];

const MIXED_STATE = stateWith(
  MIXED_ITEMS,
  "We agreed on the sidebar layout.\nNext: wire the connect form.",
);

describe("formatCatchupMarkdown", () => {
  it("prints only the title and metadata for an empty state", () => {
    expect(formatCatchupMarkdown(THREAD, emptyWorkingMemory("t3code:abc", 1))).toBe(
      [
        "# Context: Stage 4 web app",
        "",
        "Thread: `t3code:abc` | Repo: `github.com/niway-dev/notekeeper` | Branch: `feat/04` | Source: t3code | Machine: `laptop`",
        "",
      ].join("\n"),
    );
  });

  it("omits the branch and machine when they are absent", () => {
    const thread: ThreadSummary = { ...THREAD, branch: null, machineId: undefined };
    expect(formatCatchupMarkdown(thread, emptyWorkingMemory("t3code:abc", 1))).toBe(
      [
        "# Context: Stage 4 web app",
        "",
        "Thread: `t3code:abc` | Repo: `github.com/niway-dev/notekeeper` | Source: t3code",
        "",
      ].join("\n"),
    );
  });

  it("prints only the sections that have content", () => {
    const state = stateWith([
      item({ id: "p", kind: "decision", status: "proposed", text: "Only a proposal" }),
    ]);
    expect(formatCatchupMarkdown(THREAD, state)).toBe(
      [
        "# Context: Stage 4 web app",
        "",
        "Thread: `t3code:abc` | Repo: `github.com/niway-dev/notekeeper` | Branch: `feat/04` | Source: t3code | Machine: `laptop`",
        "",
        "## Proposed (not confirmed)",
        "",
        "- Only a proposal",
        "",
      ].join("\n"),
    );
  });

  it("renders a mixed state with every section in order", () => {
    expect(formatCatchupMarkdown(THREAD, MIXED_STATE)).toBe(
      [
        "# Context: Stage 4 web app",
        "",
        "Thread: `t3code:abc` | Repo: `github.com/niway-dev/notekeeper` | Branch: `feat/04` | Source: t3code | Machine: `laptop`",
        "",
        "## Where we left off",
        "",
        "We agreed on the sidebar layout. Next: wire the connect form.",
        "",
        "## Confirmed decisions",
        "",
        "- Sidebar is 320-420px _(edited by human)_",
        "- Use Convex as the backend",
        "",
        "## Proposed (not confirmed)",
        "",
        "- Ship CSS modules",
        "",
        "## Open questions",
        "",
        "- Who owns the token?",
        "",
        "## Next steps",
        "",
        "- Write the connection form",
        "",
        "## Parked",
        "",
        "- Terminal TUI",
        "",
      ].join("\n"),
    );
  });

  it("never prints superseded decisions or finished items", () => {
    const output = formatCatchupMarkdown(THREAD, MIXED_STATE);
    expect(output).not.toContain("Use Postgres");
    expect(output).not.toContain("Old question");
    expect(output).not.toContain("Scaffold app");
    expect(output).not.toContain("Old topic");
  });
});

describe("formatAdrMarkdown", () => {
  it("renders a proposed ADR with placeholder consequences for an empty state", () => {
    expect(formatAdrMarkdown(THREAD, emptyWorkingMemory("t3code:abc", 1))).toBe(
      [
        "# ADR: Stage 4 web app",
        "",
        "Status: Proposed",
        "",
        "Thread: `t3code:abc` | Repo: `github.com/niway-dev/notekeeper` | Branch: `feat/04` | Source: t3code | Machine: `laptop`",
        "",
        "## Consequences",
        "",
        "_To be recorded once the decision is implemented._",
        "",
      ].join("\n"),
    );
  });

  it("renders decisions with quotes, alternatives and consequences for a mixed state", () => {
    expect(formatAdrMarkdown(THREAD, MIXED_STATE)).toBe(
      [
        "# ADR: Stage 4 web app",
        "",
        "Status: Accepted",
        "",
        "Thread: `t3code:abc` | Repo: `github.com/niway-dev/notekeeper` | Branch: `feat/04` | Source: t3code | Machine: `laptop`",
        "",
        "## Context",
        "",
        "We agreed on the sidebar layout. Next: wire the connect form.",
        "",
        "## Decision",
        "",
        "### 1. Sidebar is 320-420px _(edited by human)_",
        "",
        "> Sidebar width 360px.",
        "> Keep it narrow.",
        "",
        "Source: message `m1`",
        "",
        "### 2. Use Convex as the backend",
        "",
        "> Let's use Convex.",
        "",
        "Source: message `m2`",
        "",
        "## Alternatives and superseded",
        "",
        "- Superseded: Use Postgres (source: `m0`)",
        "- Proposed: Ship CSS modules (source: `m3`)",
        "",
        "## Consequences",
        "",
        "_To be recorded once the decision is implemented._",
        "",
      ].join("\n"),
    );
  });

  it("keeps superseded decisions out of the Decision section", () => {
    const output = formatAdrMarkdown(THREAD, MIXED_STATE);
    const decisionSection = output.slice(
      output.indexOf("## Decision"),
      output.indexOf("## Alternatives"),
    );
    expect(decisionSection).not.toContain("Use Postgres");
    expect(output).toContain("- Superseded: Use Postgres (source: `m0`)");
  });
});

describe("determinism", () => {
  it("produces the same output regardless of item insertion order", () => {
    const reversed = stateWith([...MIXED_ITEMS].reverse(), MIXED_STATE.brief);
    expect(formatCatchupMarkdown(THREAD, reversed)).toBe(
      formatCatchupMarkdown(THREAD, MIXED_STATE),
    );
    expect(formatAdrMarkdown(THREAD, reversed)).toBe(formatAdrMarkdown(THREAD, MIXED_STATE));
  });

  it("orders items with equal createdAt by id", () => {
    const tied = stateWith([
      item({ id: "b", kind: "next_step", status: "pending", text: "Second", createdAt: 7 }),
      item({ id: "a", kind: "next_step", status: "pending", text: "First", createdAt: 7 }),
    ]);
    expect(formatCatchupMarkdown(THREAD, tied)).toContain("- First\n- Second");
  });

  it("returns identical output on repeated calls and does not mutate the input", () => {
    const before = MIXED_ITEMS.map((i) => i.id);
    const first = formatCatchupMarkdown(THREAD, MIXED_STATE);
    expect(formatCatchupMarkdown(THREAD, MIXED_STATE)).toBe(first);
    expect(MIXED_ITEMS.map((i) => i.id)).toEqual(before);
  });
});
