import { describe, expect, it } from "vitest";
import { canonicalThreadId, normalizeRepoKey } from "./ids";
import { MAX_ACTIVE_ITEMS, emptyWorkingMemory, type WorkingMemoryState } from "./memory";
import { MemoryPatchSchema, type MemoryPatch, type NewMemoryItem, type PatchOp } from "./patch";
import { applyMemoryPatch } from "./reducer";

const THREAD = canonicalThreadId("t3code", "abc");

function item(id: string, overrides: Partial<NewMemoryItem> = {}): NewMemoryItem {
  return {
    id,
    kind: "decision",
    status: "proposed",
    text: `text ${id}`,
    sourceRef: { messageId: "m1", quote: "quote" },
    ...overrides,
  };
}

function patch(actor: MemoryPatch["actor"], ops: PatchOp[], createdAt = 100): MemoryPatch {
  return {
    patchId: `p-${createdAt}`,
    canonicalThreadId: THREAD,
    actor,
    ops,
    sourceTurnIds: ["t1"],
    createdAt,
  };
}

function stateWith(...ops: PatchOp[]): WorkingMemoryState {
  return applyMemoryPatch(emptyWorkingMemory(THREAD, 0), patch("extractor", ops, 1)).nextState;
}

describe("applyMemoryPatch", () => {
  it("adds extractor items without the human flag and keeps proposed vs confirmed", () => {
    const state = stateWith(
      { op: "add", item: item("a", { status: "proposed" }) },
      { op: "add", item: item("b", { status: "confirmed" }) },
    );
    expect(state.items.map((i) => [i.id, i.status, i.editedByHuman])).toEqual([
      ["a", "proposed", false],
      ["b", "confirmed", false],
    ]);
  });

  it("lets a human confirm a proposed decision and marks it human-edited", () => {
    const state = stateWith({ op: "add", item: item("a") });
    const { nextState } = applyMemoryPatch(
      state,
      patch("human", [{ op: "update", itemId: "a", status: "confirmed" }]),
    );
    expect(nextState.items[0]).toMatchObject({ status: "confirmed", editedByHuman: true });
  });

  it("marks human-added items as editedByHuman", () => {
    const { nextState } = applyMemoryPatch(
      emptyWorkingMemory(THREAD, 0),
      patch("human", [{ op: "add", item: item("h", { status: "confirmed" }) }]),
    );
    expect(nextState.items[0]?.editedByHuman).toBe(true);
  });

  it("skips extractor update/resolve/remove on human-edited items", () => {
    const edited = applyMemoryPatch(
      stateWith({ op: "add", item: item("a") }),
      patch("human", [{ op: "update", itemId: "a", text: "human text" }], 50),
    ).nextState;

    const ops: PatchOp[] = [
      { op: "update", itemId: "a", text: "extractor text" },
      { op: "resolve", itemId: "a" },
      { op: "remove", itemId: "a" },
    ];
    const result = applyMemoryPatch(edited, patch("extractor", ops, 60));

    expect(result.appliedOps).toEqual([]);
    expect(result.skippedOps.map((s) => s.reason)).toEqual([
      "human_edited",
      "human_edited",
      "human_edited",
    ]);
    expect(result.nextState).toBe(edited);
    expect(result.nextState.items[0]?.text).toBe("human text");
  });

  it("still applies extractor ops on untouched items in the same patch", () => {
    const base = applyMemoryPatch(
      stateWith({ op: "add", item: item("a") }, { op: "add", item: item("b") }),
      patch("human", [{ op: "update", itemId: "a", text: "mine" }], 50),
    ).nextState;
    const result = applyMemoryPatch(
      base,
      patch(
        "extractor",
        [
          { op: "update", itemId: "a", text: "x" },
          { op: "update", itemId: "b", text: "y" },
        ],
        60,
      ),
    );
    expect(result.appliedOps).toHaveLength(1);
    expect(result.skippedOps).toHaveLength(1);
    expect(result.nextState.items.find((i) => i.id === "b")?.text).toBe("y");
  });

  it("resolves items to the terminal status of their kind", () => {
    const state = stateWith(
      { op: "add", item: item("q", { kind: "open_question", status: "open" }) },
      { op: "add", item: item("s", { kind: "next_step", status: "pending" }) },
    );
    const { nextState } = applyMemoryPatch(
      state,
      patch("extractor", [
        { op: "resolve", itemId: "q" },
        { op: "resolve", itemId: "s" },
      ]),
    );
    expect(nextState.items.map((i) => i.status)).toEqual(["resolved", "done"]);
  });

  it("skips ops on unknown items and duplicate ids", () => {
    const state = stateWith({ op: "add", item: item("a") });
    const result = applyMemoryPatch(
      state,
      patch("extractor", [
        { op: "update", itemId: "zzz", text: "x" },
        { op: "add", item: item("a") },
      ]),
    );
    expect(result.skippedOps.map((s) => s.reason)).toEqual(["not_found", "duplicate_id"]);
  });

  it("increments stateVersion once per patch with changes and never on empty changes", () => {
    const s0 = emptyWorkingMemory(THREAD, 0);
    const s1 = applyMemoryPatch(
      s0,
      patch("extractor", [
        { op: "set_brief", brief: "hello" },
        { op: "add", item: item("a") },
      ]),
    ).nextState;
    expect(s1.stateVersion).toBe(1);
    expect(s1.brief).toBe("hello");

    const noop = applyMemoryPatch(s1, patch("extractor", []));
    expect(noop.nextState.stateVersion).toBe(1);
    expect(noop.nextState).toBe(s1);

    const s2 = applyMemoryPatch(s1, patch("human", [{ op: "remove", itemId: "a" }])).nextState;
    expect(s2.stateVersion).toBe(2);
    expect(s2.items).toEqual([]);
  });

  it("does not bump stateVersion when every op is skipped", () => {
    const state = stateWith({ op: "add", item: item("a") });
    const result = applyMemoryPatch(
      state,
      patch("extractor", [{ op: "update", itemId: "nope", text: "x" }]),
    );
    expect(result.nextState.stateVersion).toBe(state.stateVersion);
  });

  it("enforces the soft cap of 20 active items but ignores inactive ones", () => {
    const fill: PatchOp[] = Array.from({ length: MAX_ACTIVE_ITEMS }, (_, i) => ({
      op: "add",
      item: item(`i${i}`),
    }));
    const full = stateWith(...fill);
    expect(full.items).toHaveLength(MAX_ACTIVE_ITEMS);

    const over = applyMemoryPatch(full, patch("extractor", [{ op: "add", item: item("extra") }]));
    expect(over.skippedOps[0]?.reason).toBe("active_cap_reached");
    expect(over.nextState.items).toHaveLength(MAX_ACTIVE_ITEMS);

    const freed = applyMemoryPatch(full, patch("human", [{ op: "resolve", itemId: "i0" }]));
    const again = applyMemoryPatch(
      freed.nextState,
      patch("extractor", [{ op: "add", item: item("extra") }]),
    );
    expect(again.appliedOps).toHaveLength(1);
  });

  it("skips patches addressed to another thread", () => {
    const other = {
      ...patch("extractor", [{ op: "set_brief", brief: "x" }]),
      canonicalThreadId: "x:y",
    };
    const result = applyMemoryPatch(emptyWorkingMemory(THREAD, 0), other);
    expect(result.skippedOps[0]?.reason).toBe("wrong_thread");
  });
});

describe("MemoryPatchSchema", () => {
  it("rejects over-long item text", () => {
    const bad = patch("extractor", [{ op: "add", item: item("a", { text: "x".repeat(241) }) }]);
    expect(MemoryPatchSchema.safeParse(bad).success).toBe(false);
  });
});

describe("normalizeRepoKey", () => {
  it("normalizes SSH remotes", () => {
    expect(normalizeRepoKey("git@github.com:niway-dev/notekeeper.git")).toBe(
      "github.com/niway-dev/notekeeper",
    );
  });

  it("resolves custom SSH host aliases", () => {
    expect(normalizeRepoKey("git@github-csdev:niway-dev/notekeeper.git")).toBe(
      "github.com/niway-dev/notekeeper",
    );
  });

  it("keeps unknown SSH hosts", () => {
    expect(normalizeRepoKey("git@git.example.com:team/repo.git")).toBe("git.example.com/team/repo");
  });

  it("normalizes HTTPS remotes and strips .git and credentials", () => {
    expect(normalizeRepoKey("https://github.com/niway-dev/notekeeper.git")).toBe(
      "github.com/niway-dev/notekeeper",
    );
    expect(normalizeRepoKey("https://user:tok@GitHub.com/niway-dev/notekeeper/")).toBe(
      "github.com/niway-dev/notekeeper",
    );
  });

  it("normalizes ssh:// URLs with ports", () => {
    expect(normalizeRepoKey("ssh://git@gitlab.com:2222/group/repo.git")).toBe(
      "gitlab.com/group/repo",
    );
  });

  it("falls back to local:<basename> for paths", () => {
    expect(normalizeRepoKey("/home/me/Workspace/notekeeper")).toBe("local:notekeeper");
    expect(normalizeRepoKey("/home/me/Workspace/notekeeper/")).toBe("local:notekeeper");
    expect(normalizeRepoKey("")).toBe("local:unknown");
  });
});
