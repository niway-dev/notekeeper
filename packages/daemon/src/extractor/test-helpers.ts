import type { ExtractionInput } from "@notekeeper/application/working-memory";

export function makeInput(overrides: Partial<ExtractionInput> = {}): ExtractionInput {
  return {
    canonicalThreadId: "claude-code:abc",
    threadTitle: "Cache layer",
    repoKey: "github.com/x/y",
    currentState: {
      canonicalThreadId: "claude-code:abc",
      brief: "Designing the cache.",
      items: [
        {
          id: "i1",
          kind: "decision",
          status: "confirmed",
          text: "Human edited decision",
          sourceRef: { messageId: "m0", quote: "q" },
          editedByHuman: true,
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: "i2",
          kind: "open_question",
          status: "open",
          text: "Eviction policy?",
          sourceRef: { messageId: "m0", quote: "q" },
          editedByHuman: false,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      stateVersion: 1,
    } as ExtractionInput["currentState"],
    bufferedTurns: [
      {
        turnId: "t1",
        canonicalThreadId: "claude-code:abc",
        source: "claude-code",
        repoKey: "github.com/x/y",
        branch: null,
        threadTitle: "Cache layer",
        userMessage: { id: "u1", text: "go with option B", createdAt: 1 },
        assistantMessage: { id: "a1", text: "Done.", createdAt: 2 },
      },
    ],
    ...overrides,
  };
}
