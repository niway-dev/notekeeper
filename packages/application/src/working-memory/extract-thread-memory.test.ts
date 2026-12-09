import {
  canonicalThreadId,
  emptyWorkingMemory,
  type NormalizedTurn,
  type PatchOp,
  type WorkingMemoryState,
} from "@notekeeper/domain/working-memory";
import { describe, expect, it } from "vitest";
import { extractThreadMemory } from "./extract-thread-memory";
import type { ExtractionInput, ExtractorPort } from "./ports";

const THREAD = canonicalThreadId("t3code", "abc");

const turn: NormalizedTurn = {
  turnId: "turn-1",
  canonicalThreadId: THREAD,
  source: "t3code",
  repoKey: "repo",
  branch: null,
  threadTitle: "title",
  userMessage: { id: "u1", text: "go with option B", createdAt: 1 },
  assistantMessage: { id: "a1", text: "ok", createdAt: 2 },
};

function addOp(id: string, messageId: string, quote: string): PatchOp {
  return {
    op: "add",
    item: {
      id,
      kind: "decision",
      status: "confirmed",
      text: `t ${id}`,
      sourceRef: { messageId, quote },
    },
  };
}

function fake(ops: PatchOp[]): ExtractorPort {
  return {
    name: "fake",
    extract: async () => ({ ops, provider: "fake", model: "m", durationMs: 1 }),
  };
}

function run(ops: PatchOp[], currentState: WorkingMemoryState = emptyWorkingMemory(THREAD, 0)) {
  const input: ExtractionInput = {
    canonicalThreadId: THREAD,
    threadTitle: "title",
    repoKey: "repo",
    currentState,
    bufferedTurns: [turn],
  };
  return extractThreadMemory({
    extractor: fake(ops),
    input,
    now: () => 500,
    newId: () => "patch-1",
  });
}

describe("extractThreadMemory", () => {
  it("applies valid ops with an extractor patch", async () => {
    const result = await run([addOp("x", "u1", "go with option B"), addOp("y", "a1", "ok")]);
    expect(result.patch).toMatchObject({
      patchId: "patch-1",
      actor: "extractor",
      sourceTurnIds: ["turn-1"],
      createdAt: 500,
    });
    expect(result.appliedOps).toHaveLength(2);
    expect(result.nextState.items.map((i) => i.id)).toEqual(["x", "y"]);
    expect(result.droppedOps).toEqual([]);
  });

  it("drops ops citing an unknown message id", async () => {
    const result = await run([addOp("x", "ghost", "q"), addOp("y", "u1", "q")]);
    expect(result.droppedOps.map((d) => d.reason)).toEqual(["unknown_message_id"]);
    expect(result.nextState.items.map((i) => i.id)).toEqual(["y"]);
  });

  it("drops quotes over 280 chars and missing quotes", async () => {
    const result = await run([addOp("x", "u1", "q".repeat(281)), addOp("y", "u1", "")]);
    expect(result.droppedOps.map((d) => d.reason)).toEqual(["quote_too_long", "missing_quote"]);
    expect(result.patch).toBeNull();
  });

  it("treats an empty op list as a valid no-op", async () => {
    const state = emptyWorkingMemory(THREAD, 0);
    const result = await run([], state);
    expect(result.patch).toBeNull();
    expect(result.nextState).toBe(state);
    expect(result.appliedOps).toEqual([]);
  });

  it("returns a null patch and unchanged state when everything is dropped", async () => {
    const state = emptyWorkingMemory(THREAD, 0);
    const result = await run([addOp("x", "ghost", "q")], state);
    expect(result.patch).toBeNull();
    expect(result.nextState).toBe(state);
  });

  it("skips ops on human-edited items via the reducer", async () => {
    const seeded = await run([addOp("x", "u1", "q")]);
    const edited: WorkingMemoryState = {
      ...seeded.nextState,
      items: seeded.nextState.items.map((i) => ({ ...i, editedByHuman: true })),
    };
    const result = await run([{ op: "update", itemId: "x", text: "changed" }], edited);
    expect(result.skippedOps.map((s) => s.reason)).toEqual(["human_edited"]);
    expect(result.nextState.items[0]?.text).toBe("t x");
  });
});
