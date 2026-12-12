'use client';

import { createContext, useContext, useEffect, useMemo, useState } from 'react';

export interface DeskProject {
  id: string;
  name: string;
}

interface DeskState {
  /** The project open now, or the last one opened (so desk links go straight to it). */
  project: DeskProject | null;
  open: (p: DeskProject) => void;
}

const DeskContext = createContext<DeskState>({ project: null, open: () => undefined });

/** Remembers the open project for the sidebar, which sits above the project pages. */
export function DeskProvider({
  account,
  children,
}: {
  account: string | null;
  children: React.ReactNode;
}) {
  const [last, setLast] = useState<{ account: string | null; project: DeskProject } | null>(null);
  const value = useMemo<DeskState>(
    () => ({
      // Forgotten when another wallet connects.
      project: last && last.account === account ? last.project : null,
      open: (project) => {
        setLast({ account, project });
      },
    }),
    [last, account],
  );
  return <DeskContext.Provider value={value}>{children}</DeskContext.Provider>;
}

export function useDeskProject(): DeskProject | null {
  return useContext(DeskContext).project;
}

/** Rendered by the project layout: tells the sidebar which project is open. */
export function OpenProject({ id, name }: DeskProject) {
  const { project, open } = useContext(DeskContext);
  useEffect(() => {
    if (project?.id !== id || project.name !== name) open({ id, name });
  }, [project, open, id, name]);
  return null;
}
