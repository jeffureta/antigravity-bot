import { createContext, useContext, type ReactNode } from "react";

export type ConnectionState = "online" | "reconnecting" | "offline";

export interface SyncStatusValue {
  connectionState: ConnectionState;
  onRetry: () => void;
}

const DEFAULT_SYNC_STATUS: SyncStatusValue = {
  connectionState: "online",
  onRetry: () => undefined,
};

const SyncStatusContext = createContext<SyncStatusValue>(DEFAULT_SYNC_STATUS);

export function SyncStatusProvider({
  connectionState,
  onRetry,
  children,
}: {
  connectionState: ConnectionState;
  onRetry: () => void;
  children: ReactNode;
}) {
  return (
    <SyncStatusContext.Provider value={{ connectionState, onRetry }}>
      {children}
    </SyncStatusContext.Provider>
  );
}

export function useSyncStatus(): SyncStatusValue {
  return useContext(SyncStatusContext);
}
