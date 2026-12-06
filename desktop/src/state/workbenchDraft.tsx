import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export interface ScheduleDraftPrefill {
  title: string;
  platforms: string[];
  notes: string;
  benchmarkVideoId?: string | null;
  brand?: string | null;
  scheduledDay?: string | null;
  originType?: 'benchmarkClip' | 'commentQuestion' | 'manual' | string | null;
  benchmarkClipRange?: [number, number] | null;
  hookArchetype?: string | null;
  platformVariants?: Record<string, string> | null;
  triageState?: 'inbox' | 'scheduled' | 'evergreen' | string | null;
}

export interface SchedulePrefillContextValue {
  schedulePrefill: ScheduleDraftPrefill | null;
  setSchedulePrefill: (draft: ScheduleDraftPrefill | null) => void;
  clearSchedulePrefill: () => void;
}

const SchedulePrefillContext = createContext<SchedulePrefillContextValue | null>(null);

export function SchedulePrefillProvider({ children }: { children: ReactNode }) {
  const [schedulePrefill, setSchedulePrefillState] =
    useState<ScheduleDraftPrefill | null>(null);

  const setSchedulePrefill = useCallback((draft: ScheduleDraftPrefill | null) => {
    setSchedulePrefillState(draft);
  }, []);

  const clearSchedulePrefill = useCallback(() => {
    setSchedulePrefillState(null);
  }, []);

  const value = useMemo<SchedulePrefillContextValue>(
    () => ({
      schedulePrefill,
      setSchedulePrefill,
      clearSchedulePrefill,
    }),
    [schedulePrefill, setSchedulePrefill, clearSchedulePrefill],
  );

  return (
    <SchedulePrefillContext.Provider value={value}>
      {children}
    </SchedulePrefillContext.Provider>
  );
}

export function useSchedulePrefill(): SchedulePrefillContextValue {
  const ctx = useContext(SchedulePrefillContext);
  if (!ctx) {
    throw new Error('useSchedulePrefill must be used inside SchedulePrefillProvider');
  }
  return ctx;
}
