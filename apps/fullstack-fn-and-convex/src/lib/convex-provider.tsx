import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { ConvexProvider, ConvexReactClient } from "convex/react";

import {
  disconnect,
  getServerSnapshot,
  getSnapshot,
  subscribe,
  type Connection,
} from "./connection-store";

export interface ConnectionState {
  /** `undefined` until the browser has read storage, `null` when disconnected. */
  connection: Connection | null | undefined;
  /** The Notekeeper token to pass as `token` to every Convex function, or `null`. */
  token: string | null;
  disconnect: () => void;
}

const ConnectionContext = createContext<ConnectionState>({
  connection: undefined,
  token: null,
  disconnect,
});

export function useConnection(): ConnectionState {
  return useContext(ConnectionContext);
}

/** The saved token. Throws outside a connected tree so a missing connection is loud. */
export function useToken(): string {
  const { token } = useConnection();
  if (token === null) throw new Error("useToken requires an active connection.");
  return token;
}

/**
 * Builds a `ConvexReactClient` from the saved URL, recreates it when the URL changes and closes
 * it on cleanup. Children render without a Convex client only while disconnected; while
 * connected they wait for the client of the current URL.
 */
export function ConvexConnectionProvider({ children }: { children: ReactNode }) {
  const connection = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const convexUrl = connection?.convexUrl ?? null;
  const [active, setActive] = useState<{ url: string; client: ConvexReactClient } | null>(null);

  useEffect(() => {
    if (convexUrl === null) {
      setActive(null);
      return;
    }
    const client = new ConvexReactClient(convexUrl);
    setActive({ url: convexUrl, client });
    return () => {
      setActive(null);
      void client.close();
    };
  }, [convexUrl]);

  const state: ConnectionState = {
    connection,
    token: connection?.token ?? null,
    disconnect,
  };

  if (convexUrl === null) {
    return <ConnectionContext.Provider value={state}>{children}</ConnectionContext.Provider>;
  }
  if (active === null || active.url !== convexUrl) return null;
  return (
    <ConnectionContext.Provider value={state}>
      <ConvexProvider client={active.client}>{children}</ConvexProvider>
    </ConnectionContext.Provider>
  );
}
