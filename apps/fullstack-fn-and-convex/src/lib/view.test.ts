import { describe, expect, it } from "vitest";
import type { MemoryItem } from "@notekeeper/domain/working-memory";

import { groupItems, slugify } from "./memory-view";
import { relativeTime } from "./time";

function item(id: string, kind: MemoryItem["kind"], status: MemoryItem["status"], createdAt = 1) {
  return {
    id,
    kind,
    status,
    text: id,
    sourceRef: { messageId: "m", quote: "" },
    editedByHuman: false,
    createdAt,
    updatedAt: createdAt,
  } satisfies MemoryItem;
}

describe("groupItems", () => {
  it("buckets by kind and hides superseded and resolved items", () => {
    const groups = groupItems([
      item("a", "decision", "confirmed"),
      item("b", "decision", "proposed"),
      item("c", "decision", "superseded"),
      item("d", "open_question", "open"),
      item("e", "open_question", "resolved"),
      item("f", "next_step", "done", 1),
      item("g", "next_step", "pending", 2),
      item("h", "parked_topic", "parked"),
    ]);
    expect(groups.confirmed.map((i) => i.id)).toEqual(["a"]);
    expect(groups.proposed.map((i) => i.id)).toEqual(["b"]);
    expect(groups.questions.map((i) => i.id)).toEqual(["d"]);
    expect(groups.steps.map((i) => i.id)).toEqual(["g", "f"]);
    expect(groups.parked.map((i) => i.id)).toEqual(["h"]);
  });
});

describe("relativeTime", () => {
  it("formats each range", () => {
    const now = 1_000_000_000;
    expect(relativeTime(now - 2_000, now)).toBe("just now");
    expect(relativeTime(now - 12_000, now)).toBe("12s ago");
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5m ago");
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3h ago");
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe("2d ago");
  });
});

describe("slugify", () => {
  it("makes a file-name slug", () => {
    expect(slugify("Web app: v0 / dashboard!")).toBe("web-app-v0-dashboard");
    expect(slugify("???")).toBe("thread");
  });
});
