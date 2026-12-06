import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  getSafeDataDir,
  getWorkspaceSnapshot,
  isDemoBridgeActive,
  isTauriRuntime,
  setDemoBridge,
  subscribeStateUpdated,
  type SafeDataDirDto,
  type WorkspaceSnapshotDto,
} from '../api';
import { createDemoShowcaseBridge } from '../domain/demoShowcaseSeed';

export interface WorkspaceContextValue {
  snapshot: WorkspaceSnapshotDto | null;
  safeDataDir: SafeDataDirDto | null;
  loading: boolean;
  error: string | null;
  isTauri: boolean;
  isDemoMode: boolean;
  refreshSnapshot: () => Promise<void>;
  enterDemoMode: () => Promise<void>;
  exitDemoMode: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshotDto | null>(null);
  const [safeDataDir, setSafeDataDir] = useState<SafeDataDirDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isDemoMode, setIsDemoMode] = useState<boolean>(() => isDemoBridgeActive());
  const [bridgeEpoch, setBridgeEpoch] = useState(0);
  const generationRef = useRef(0);
  const demoSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const demoOwnedRef = useRef(false);
  const inTauri = isTauriRuntime();

  const refreshSnapshot = useCallback(async () => {
    const gen = ++generationRef.current;
    const isStale = () => !mountedRef.current || gen !== generationRef.current;
    setLoading(true);
    setError(null);
    try {
      const [snap, dir] = await Promise.all([
        getWorkspaceSnapshot(),
        getSafeDataDir().catch(() => null),
      ]);
      if (isStale()) return;
      setSnapshot(snap);
      if (dir) {
        setSafeDataDir(dir);
      } else if (snap.safeDataDir) {
        setSafeDataDir({
          rootDir: snap.safeDataDir,
          backupsDir: `${snap.safeDataDir.replace(/\/+$/, '')}/backups`,
          isIsolatedRoot: snap.isIsolatedRoot,
        });
      }
    } catch (err) {
      if (isStale()) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!isStale()) {
        setLoading(false);
      }
    }
  }, []);

  const enterDemoMode = useCallback(async () => {
    const seq = ++demoSeqRef.current;
    const demoBridge = await createDemoShowcaseBridge();
    if (!mountedRef.current || seq !== demoSeqRef.current) return;
    setDemoBridge(demoBridge);
    demoOwnedRef.current = true;
    setIsDemoMode(true);
    setBridgeEpoch((prev) => prev + 1);
    await refreshSnapshot();
  }, [refreshSnapshot]);

  const exitDemoMode = useCallback(async () => {
    demoSeqRef.current += 1;
    setDemoBridge(null);
    demoOwnedRef.current = false;
    setIsDemoMode(false);
    setBridgeEpoch((prev) => prev + 1);
    await refreshSnapshot();
  }, [refreshSnapshot]);

  useEffect(() => {
    mountedRef.current = true;
    void refreshSnapshot();
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      if (demoOwnedRef.current) {
        demoOwnedRef.current = false;
        setDemoBridge(null);
      }
    };
  }, [refreshSnapshot]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void subscribeStateUpdated(() => {
      if (!cancelled) {
        void refreshSnapshot();
      }
    }).then((fn) => {
      if (cancelled) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [refreshSnapshot, bridgeEpoch]);

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      snapshot,
      safeDataDir,
      loading,
      error,
      isTauri: inTauri,
      isDemoMode,
      refreshSnapshot,
      enterDemoMode,
      exitDemoMode,
    }),
    [
      snapshot,
      safeDataDir,
      loading,
      error,
      inTauri,
      isDemoMode,
      refreshSnapshot,
      enterDemoMode,
      exitDemoMode,
    ],
  );

  return (
    <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error('useWorkspace must be used inside WorkspaceProvider');
  }
  return ctx;
}

export function useOptionalWorkspace(): WorkspaceContextValue | null {
  return useContext(WorkspaceContext);
}
