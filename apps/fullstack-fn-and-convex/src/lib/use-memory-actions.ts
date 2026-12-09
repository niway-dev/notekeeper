import { useCallback } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";

import { humanEditRef, requestRefreshRef, type HumanAction } from "./api";
import { useToken } from "./convex-provider";

/** Human edits and refresh requests for one thread. Failures surface as a toast. */
export function useMemoryActions(canonicalThreadId: string) {
  const token = useToken();
  const humanEdit = useMutation(humanEditRef);
  const requestRefresh = useMutation(requestRefreshRef);

  const edit = useCallback(
    async (action: HumanAction) => {
      try {
        await humanEdit({ token, canonicalThreadId, action });
      } catch {
        toast.error("That change was not saved. Check your connection and try again.");
      }
    },
    [humanEdit, token, canonicalThreadId],
  );

  const refresh = useCallback(async () => {
    try {
      await requestRefresh({ token, canonicalThreadId });
      toast.success("Refresh requested. The machine that owns this thread will update it.");
    } catch {
      toast.error("Could not request a refresh.");
    }
  }, [requestRefresh, token, canonicalThreadId]);

  return { edit, refresh };
}
