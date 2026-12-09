export const DAEMON_NAME = "@notekeeper/daemon" as const;
export const DAEMON_VERSION = "0.0.1" as const;
export { createAdapterManager } from "./adapters/manager";
export type { AdapterManager, AdapterManagerOptions, RunOnceResult } from "./adapters/manager";
export * from "./extractor";
export * from "./sync";
