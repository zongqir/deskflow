import React, { createContext, useContext } from "react";
import type { WorkspaceActionBundles } from "../hooks/useWorkspaceOps.js";

const WorkspaceActionsContext = createContext<WorkspaceActionBundles | null>(null);

export interface WorkspaceActionsProviderProps {
  value: WorkspaceActionBundles;
  children: React.ReactNode;
}

export const WorkspaceActionsProvider: React.FC<WorkspaceActionsProviderProps> = ({
  value,
  children,
}) => (
  <WorkspaceActionsContext.Provider value={value}>
    {children}
  </WorkspaceActionsContext.Provider>
);

export function useWorkspaceActions(): WorkspaceActionBundles {
  const ctx = useContext(WorkspaceActionsContext);
  if (!ctx) {
    throw new Error("useWorkspaceActions must be used within WorkspaceActionsProvider");
  }
  return ctx;
}
