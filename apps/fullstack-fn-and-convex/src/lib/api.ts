/**
 * Typed references to the Convex functions this app calls. They are built with
 * `makeFunctionReference` from the function names, so the app does not depend on the
 * `convex-api` package: the user's own deployment is the contract. Every function takes the
 * Notekeeper `token`.
 */
import { makeFunctionReference } from "convex/server";
import type { MemoryItem, MemoryItemKind, ThreadSource } from "@notekeeper/domain/working-memory";

export interface ThreadDoc {
  canonicalThreadId: string;
  source: ThreadSource;
  repoKey: string;
  branch?: string;
  machineId: string;
  title: string;
  brief: string;
  briefEditedByHuman?: boolean;
  stateVersion: number;
  archived: boolean;
  refreshRequestedAt?: number;
  lastTurnAt: number;
  updatedAt: number;
}

export interface ThreadWithMemory {
  thread: ThreadDoc;
  items: MemoryItem[];
}

/** What a human can do to a thread's memory (mirrors the `memory.humanEdit` action union). */
export type HumanAction =
  | { type: "setBrief"; brief: string }
  | { type: "confirmDecision"; itemId: string }
  | { type: "resolve"; itemId: string }
  | { type: "edit"; itemId: string; text?: string; status?: string }
  | { type: "addNote"; kind: MemoryItemKind; text: string; itemId?: string }
  | { type: "remove"; itemId: string };

export type ListArgs = { token: string; archived?: boolean; search?: string };

export const listThreadsRef = makeFunctionReference<"query", ListArgs, ThreadDoc[]>("threads:list");

export const getWithMemoryRef = makeFunctionReference<
  "query",
  { token: string; canonicalThreadId: string },
  ThreadWithMemory | null
>("threads:getWithMemory");

export const requestRefreshRef = makeFunctionReference<
  "mutation",
  { token: string; canonicalThreadId: string },
  null
>("threads:requestRefresh");

export const humanEditRef = makeFunctionReference<
  "mutation",
  { token: string; canonicalThreadId: string; action: HumanAction },
  { stateVersion: number; appliedCount: number; skippedCount: number }
>("memory:humanEdit");
