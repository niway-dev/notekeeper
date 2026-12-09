import { createFileRoute } from "@tanstack/react-router";

import { ThreadWorkspace } from "@/components/ThreadWorkspace";

export const Route = createFileRoute("/thread/$threadId")({
  component: ThreadPage,
});

/** Deep link: `/thread/<canonicalThreadId>`, for pinning one thread in T3 Code's Preview pane. */
function ThreadPage() {
  const { threadId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <ThreadWorkspace
      selectedId={threadId}
      onSelect={(id) => navigate({ to: "/thread/$threadId", params: { threadId: id } })}
    />
  );
}
