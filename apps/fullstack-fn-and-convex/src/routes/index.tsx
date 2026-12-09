import { createFileRoute } from "@tanstack/react-router";

import { ThreadWorkspace } from "@/components/ThreadWorkspace";

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): { thread?: string } =>
    typeof search.thread === "string" && search.thread !== "" ? { thread: search.thread } : {},
  component: HomePage,
});

function HomePage() {
  const { thread } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ThreadWorkspace
      selectedId={thread}
      onSelect={(id) => navigate({ search: { thread: id }, replace: true })}
    />
  );
}
