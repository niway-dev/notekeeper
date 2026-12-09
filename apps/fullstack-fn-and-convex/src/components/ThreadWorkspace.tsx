import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useQuery } from "convex/react";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";

import { listThreadsRef, type ThreadDoc } from "@/lib/api";
import { useConnection, useToken } from "@/lib/convex-provider";
import { useMediaQuery } from "@/lib/use-media-query";
import { ConnectForm } from "./ConnectForm";
import Loader from "./loader";
import { SettingsMenu } from "./SettingsMenu";
import { ThreadPane } from "./ThreadPane";
import { ThreadRail } from "./ThreadRail";
import { ThreadSwitcher } from "./ThreadSwitcher";

const styles = stylex.create({
  sidebar: {
    display: "flex",
    flexDirection: "column",
    height: "100svh",
    minWidth: 0,
  },
  topBar: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    padding: tokens.space2,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
    backgroundColor: "var(--background)",
  },
  body: { flex: 1, minHeight: 0 },
  dashboard: {
    display: "grid",
    gridTemplateColumns: "minmax(280px, 360px) minmax(0, 1fr)",
    height: "100svh",
  },
  detail: { minWidth: 0, minHeight: 0, height: "100%" },
  detailInner: { maxWidth: "860px", height: "100%", marginInline: "auto" },
});

interface Props {
  /** Canonical id from `?thread=` or the deep-link route; `undefined` means "most recent". */
  selectedId: string | undefined;
  onSelect: (canonicalThreadId: string) => void;
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

interface LayoutProps {
  threads: readonly ThreadDoc[];
  activeId: string | null;
  onSelect: (canonicalThreadId: string) => void;
  children: ReactNode;
}

/** Under 768px: compact top bar (switcher, settings) above one thread card. */
export function SidebarLayout({ threads, activeId, onSelect, children }: LayoutProps) {
  return (
    <div {...stylex.props(styles.sidebar)}>
      <div {...stylex.props(styles.topBar)}>
        <ThreadSwitcher threads={threads} value={activeId} onChange={onSelect} />
        <SettingsMenu />
      </div>
      <div {...stylex.props(styles.body)}>{children}</div>
    </div>
  );
}

/** From 768px: thread rail on the left, the same thread card on the right. */
export function DashboardLayout({
  threads,
  activeId,
  onSelect,
  search,
  onSearch,
  archived,
  onArchived,
  children,
}: LayoutProps & {
  search: string;
  onSearch: (value: string) => void;
  archived: boolean;
  onArchived: (value: boolean) => void;
}) {
  return (
    <div {...stylex.props(styles.dashboard)}>
      <ThreadRail
        threads={threads}
        selectedId={activeId}
        onSelect={onSelect}
        search={search}
        onSearch={onSearch}
        archived={archived}
        onArchived={onArchived}
      />
      <div {...stylex.props(styles.detail)}>
        <div {...stylex.props(styles.detailInner)}>{children}</div>
      </div>
    </div>
  );
}

function Connected({ selectedId, onSelect }: Props) {
  const token = useToken();
  const wide = useMediaQuery("(min-width: 768px)");
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);
  const needle = useDebounced(search.trim(), 250);
  const threads = useQuery(listThreadsRef, {
    token,
    archived,
    ...(needle === "" ? {} : { search: needle }),
  });

  if (threads === undefined) return <Loader />;
  const activeId = selectedId ?? threads[0]?.canonicalThreadId ?? null;

  const pane = <ThreadPane canonicalThreadId={activeId} />;
  if (wide) {
    return (
      <DashboardLayout
        threads={threads}
        activeId={activeId}
        onSelect={onSelect}
        search={search}
        onSearch={setSearch}
        archived={archived}
        onArchived={setArchived}
      >
        {pane}
      </DashboardLayout>
    );
  }
  return (
    <SidebarLayout threads={threads} activeId={activeId} onSelect={onSelect}>
      {pane}
    </SidebarLayout>
  );
}

/** Connect gate plus the responsive layout: sidebar under 768px, dashboard from 768px up. */
export function ThreadWorkspace(props: Props) {
  const { connection } = useConnection();
  if (connection === undefined) return <Loader />;
  if (connection === null) return <ConnectForm />;
  return <Connected {...props} />;
}
