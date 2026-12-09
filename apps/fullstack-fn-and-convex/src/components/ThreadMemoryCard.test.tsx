import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryItem } from "@notekeeper/domain/working-memory";

import type { ThreadWithMemory } from "@/lib/api";
import { ThreadMemoryCard } from "./ThreadMemoryCard";

const { humanEdit, requestRefresh } = vi.hoisted(() => ({
  humanEdit: vi.fn(async () => ({ stateVersion: 2, appliedCount: 1, skippedCount: 0 })),
  requestRefresh: vi.fn(async () => null),
}));

vi.mock("convex/react", () => ({
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === "memory:humanEdit" ? humanEdit : requestRefresh,
}));
vi.mock("@/lib/convex-provider", () => ({ useToken: () => "tok" }));

const THREAD_ID = "t3code:abc";

function item(overrides: Partial<MemoryItem> & Pick<MemoryItem, "id" | "kind" | "status">) {
  return {
    text: `text of ${overrides.id}`,
    sourceRef: { messageId: "msg_1", quote: "" },
    editedByHuman: false,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  } satisfies MemoryItem;
}

function makeData(items: MemoryItem[], brief = "We are wiring the dashboard."): ThreadWithMemory {
  return {
    thread: {
      canonicalThreadId: THREAD_ID,
      source: "t3code",
      repoKey: "github.com/acme/notekeeper",
      branch: "feat/web",
      machineId: "laptop",
      title: "Web app",
      brief,
      stateVersion: 1,
      archived: false,
      lastTurnAt: Date.now(),
      updatedAt: Date.now() - 12_000,
    },
    items,
  };
}

const proposed = item({
  id: "d1",
  kind: "decision",
  status: "proposed",
  text: "Use native select for the switcher",
  sourceRef: { messageId: "msg_42", quote: "native select is enough at 360px", turnOrdinal: 7 },
});
const confirmed = item({
  id: "d2",
  kind: "decision",
  status: "confirmed",
  text: "Ship dark first",
});

beforeEach(() => {
  humanEdit.mockClear();
  requestRefresh.mockClear();
});

describe("ThreadMemoryCard", () => {
  it("confirms a proposed decision through memory.humanEdit", async () => {
    const user = userEvent.setup();
    render(<ThreadMemoryCard data={makeData([proposed, confirmed])} />);

    expect(screen.getByText("awaiting your OK")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Confirmed" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(humanEdit).toHaveBeenCalledWith({
      token: "tok",
      canonicalThreadId: THREAD_ID,
      action: { type: "confirmDecision", itemId: "d1" },
    });
  });

  it("dismisses a proposed decision", async () => {
    const user = userEvent.setup();
    render(<ThreadMemoryCard data={makeData([proposed])} />);
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(humanEdit).toHaveBeenCalledWith(
      expect.objectContaining({ action: { type: "remove", itemId: "d1" } }),
    );
  });

  it("saves an inline brief edit", async () => {
    const user = userEvent.setup();
    render(<ThreadMemoryCard data={makeData([])} />);

    await user.click(screen.getByRole("button", { name: "Edit brief" }));
    const area = screen.getByRole("textbox", { name: "Brief" });
    await user.clear(area);
    await user.type(area, "Rewritten by hand");
    await user.click(screen.getByRole("button", { name: "Save brief" }));

    expect(humanEdit).toHaveBeenCalledWith({
      token: "tok",
      canonicalThreadId: THREAD_ID,
      action: { type: "setBrief", brief: "Rewritten by hand" },
    });
  });

  it("does not save an unchanged brief", async () => {
    const user = userEvent.setup();
    render(<ThreadMemoryCard data={makeData([])} />);
    await user.click(screen.getByRole("button", { name: "Edit brief" }));
    await user.click(screen.getByRole("button", { name: "Save brief" }));
    expect(humanEdit).not.toHaveBeenCalled();
  });

  it("reveals the verbatim source quote and message reference on click", async () => {
    const user = userEvent.setup();
    render(<ThreadMemoryCard data={makeData([proposed])} />);
    expect(screen.queryByText("native select is enough at 360px")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Use native select/ }));
    expect(screen.getByText("native select is enough at 360px")).toBeInTheDocument();
    expect(screen.getByText(/message msg_42 \/ turn 7/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Use native select/ }));
    expect(screen.queryByText("native select is enough at 360px")).not.toBeInTheDocument();
  });

  it("shows a lock badge only on items edited by a human", () => {
    const edited = item({ ...confirmed, id: "d3", text: "Edited decision", editedByHuman: true });
    render(<ThreadMemoryCard data={makeData([confirmed, edited])} />);

    const lockedRow = screen.getByTestId("decision-d3");
    expect(within(lockedRow).getByRole("img", { name: "Edited by you" })).toBeInTheDocument();
    const plainRow = screen.getByTestId("decision-d2");
    expect(within(plainRow).queryByRole("img", { name: "Edited by you" })).not.toBeInTheDocument();
  });

  it("resolves a question and toggles a next step", async () => {
    const user = userEvent.setup();
    const question = item({ id: "q1", kind: "open_question", status: "open" });
    const step = item({ id: "s1", kind: "next_step", status: "pending", text: "Write tests" });
    render(<ThreadMemoryCard data={makeData([question, step])} />);

    await user.click(screen.getByRole("button", { name: "Mark resolved" }));
    expect(humanEdit).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: { type: "resolve", itemId: "q1" } }),
    );

    await user.click(screen.getByRole("checkbox", { name: "Write tests" }));
    expect(humanEdit).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: { type: "resolve", itemId: "s1" } }),
    );
  });

  it("shows freshness and requests a refresh", async () => {
    const user = userEvent.setup();
    render(<ThreadMemoryCard data={makeData([])} />);
    expect(screen.getByText(/updated 1\ds ago/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(requestRefresh).toHaveBeenCalledWith({ token: "tok", canonicalThreadId: THREAD_ID });
  });

  it("copies the catchup markdown", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    render(<ThreadMemoryCard data={makeData([confirmed])} />);
    await user.click(screen.getByRole("button", { name: /Copy Catchup/ }));
    expect(writeText).toHaveBeenCalledOnce();
    const text = String(writeText.mock.calls[0]?.[0]);
    expect(text).toContain("# Context: Web app");
    expect(text).toContain("Ship dark first");
  });

  it("keeps exactly two footer actions", () => {
    render(<ThreadMemoryCard data={makeData([])} />);
    expect(screen.getByRole("button", { name: /Copy Catchup/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Export MD \/ ADR/ })).toBeInTheDocument();
  });
});
