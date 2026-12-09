import type {
  MemoryItem,
  ThreadSummary,
  WorkingMemoryState,
} from "@notekeeper/domain/working-memory";

import type { ThreadDoc } from "./api";

export interface MemoryGroups {
  proposed: MemoryItem[];
  confirmed: MemoryItem[];
  questions: MemoryItem[];
  steps: MemoryItem[];
  parked: MemoryItem[];
}

function byCreation(a: MemoryItem, b: MemoryItem): number {
  return a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
}

/** Splits items into the buckets the card shows. Superseded and resolved items are not shown. */
export function groupItems(items: readonly MemoryItem[]): MemoryGroups {
  const pick = (keep: (item: MemoryItem) => boolean) => items.filter(keep).sort(byCreation);
  const steps = pick((i) => i.kind === "next_step");
  return {
    proposed: pick((i) => i.kind === "decision" && i.status === "proposed"),
    confirmed: pick((i) => i.kind === "decision" && i.status === "confirmed"),
    questions: pick((i) => i.kind === "open_question" && i.status === "open"),
    // Pending steps first, finished ones after, each in creation order.
    steps: [
      ...steps.filter((i) => i.status !== "done"),
      ...steps.filter((i) => i.status === "done"),
    ],
    parked: pick((i) => i.kind === "parked_topic" && i.status === "parked"),
  };
}

export function toSummary(thread: ThreadDoc): ThreadSummary {
  return {
    title: thread.title,
    canonicalThreadId: thread.canonicalThreadId,
    source: thread.source,
    repoKey: thread.repoKey,
    branch: thread.branch ?? null,
    machineId: thread.machineId,
  };
}

export function toState(thread: ThreadDoc, items: readonly MemoryItem[]): WorkingMemoryState {
  return {
    canonicalThreadId: thread.canonicalThreadId,
    brief: thread.brief,
    items: [...items],
    stateVersion: thread.stateVersion,
    updatedAt: thread.updatedAt,
  };
}

/** Lowercase file-name slug for downloads. */
export function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "thread" : slug.slice(0, 60);
}
