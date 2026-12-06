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
import { subscribeStateUpdated, undoDeleteAccount } from '../api';
import { isEditableElement, useNavigation, type NavigationTarget } from './navigation';
import { useWorkspace } from './workspace';

export interface PendingAccountUndo {
  undoId: string;
  displayName: string;
  accountId: string;
  brand: string;
}

export type UndoActionKind =
  | 'account'
  | 'schedule'
  | 'benchmarkAccount'
  | 'benchmarkVideo';

export interface GenericUndoEntry {
  id: string;
  kind: UndoActionKind;
  toastText: string;
  successMessage: string;
  onUndo: () => Promise<NavigationTarget | void>;
  onDiscard?: () => void;
  accountMeta?: PendingAccountUndo;
}

export interface UndoFeedbackMessage {
  type: 'ok' | 'error';
  message: string;
}

export interface AccountUndoContextValue {
  pendingUndo: PendingAccountUndo | null;
  activeUndo: GenericUndoEntry | null;
  undoFeedback: UndoFeedbackMessage | null;
  undoing: boolean;
  registerDeletedAccount: (entry: PendingAccountUndo) => void;
  registerUndoAction: (entry: GenericUndoEntry) => void;
  performUndo: () => Promise<void>;
  dismissUndo: () => void;
}

const AccountUndoContext = createContext<AccountUndoContextValue | null>(null);

export function AccountUndoProvider({ children }: { children: ReactNode }) {
  const { snapshot, isDemoMode, refreshSnapshot } = useWorkspace();
  const { navigateTo } = useNavigation();
  const [undoStack, setUndoStack] = useState<GenericUndoEntry[]>([]);
  const [undoFeedback, setUndoFeedback] = useState<UndoFeedbackMessage | null>(null);
  const [undoing, setUndoing] = useState(false);

  const undoStackRef = useRef<GenericUndoEntry[]>([]);
  const undoingRef = useRef(false);
  const feedbackTimerRef = useRef<number | null>(null);
  const prevWorkspaceRef = useRef<{ isDemoMode: boolean; stateId: string | null }>({
    isDemoMode,
    stateId: snapshot?.stateId ?? null,
  });

  undoStackRef.current = undoStack;
  undoingRef.current = undoing;

  const activeUndo = undoStack.length > 0 ? undoStack[undoStack.length - 1] : null;
  const pendingUndo = activeUndo?.accountMeta ?? null;

  const clearFeedbackTimer = () => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearFeedbackTimer();
    };
  }, []);

  useEffect(() => {
    const prev = prevWorkspaceRef.current;
    const nextStateId = snapshot?.stateId ?? prev.stateId;
    if (prev.isDemoMode !== isDemoMode) {
      prevWorkspaceRef.current = { isDemoMode, stateId: snapshot?.stateId ?? null };
      clearFeedbackTimer();
      setUndoStack([]);
      setUndoFeedback(null);
      return;
    }
    if (prev.stateId && snapshot?.stateId && prev.stateId !== snapshot.stateId) {
      for (const item of undoStackRef.current) {
        item.onDiscard?.();
      }
      prevWorkspaceRef.current = { isDemoMode, stateId: snapshot.stateId };
      clearFeedbackTimer();
      setUndoStack([]);
      setUndoFeedback(null);
      return;
    }
    prevWorkspaceRef.current = { isDemoMode, stateId: nextStateId };
  }, [isDemoMode, snapshot?.stateId]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void subscribeStateUpdated((ev) => {
      if (disposed || ev.reason !== 'restore_backup') return;
      for (const item of undoStackRef.current) {
        item.onDiscard?.();
      }
      clearFeedbackTimer();
      setUndoStack([]);
      setUndoFeedback(null);
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const scheduleFeedbackClear = useCallback(() => {
    clearFeedbackTimer();
    feedbackTimerRef.current = window.setTimeout(() => {
      setUndoFeedback(null);
      feedbackTimerRef.current = null;
    }, 4500);
  }, []);

  const registerUndoAction = useCallback((entry: GenericUndoEntry) => {
    clearFeedbackTimer();
    setUndoFeedback(null);
    setUndoStack((prev) => {
      if (prev.length >= 10) {
        const evicted = prev.slice(0, prev.length - 9);
        for (const item of evicted) {
          item.onDiscard?.();
        }
        return [...prev.slice(prev.length - 9), entry];
      }
      return [...prev, entry];
    });
  }, []);

  const registerDeletedAccount = useCallback(
    (entry: PendingAccountUndo) => {
      registerUndoAction({
        id: `account:${entry.undoId}`,
        kind: 'account',
        toastText: `已删除账号「${entry.displayName}」及其关联快照`,
        successMessage: `已恢复账号「${entry.displayName}」及其历史快照。`,
        accountMeta: entry,
        onUndo: async () => {
          const res = await undoDeleteAccount(entry.undoId);
          return {
            tab: 'accounts',
            selectedBrand: entry.brand,
            selectedAccountId: res.restoredAccountId,
          };
        },
      });
    },
    [registerUndoAction],
  );

  const dismissUndo = useCallback(() => {
    clearFeedbackTimer();
    for (const item of undoStackRef.current) {
      item.onDiscard?.();
    }
    setUndoStack([]);
    setUndoFeedback(null);
  }, []);

  const performUndo = useCallback(async () => {
    const stack = undoStackRef.current;
    const current = stack.length > 0 ? stack[stack.length - 1] : null;
    if (!current || undoingRef.current) {
      return;
    }
    undoingRef.current = true;
    setUndoing(true);
    setUndoFeedback(null);
    clearFeedbackTimer();
    try {
      const target = await current.onUndo();
      setUndoStack((prev) => prev.filter((item) => item.id !== current.id));
      await refreshSnapshot();
      if (target) {
        navigateTo(target);
      }
      setUndoFeedback({
        type: 'ok',
        message: current.successMessage,
      });
      scheduleFeedbackClear();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/已过期|不匹配|没有可撤销|已切换|恢复备份|已被占用|不存在/.test(msg)) {
        setUndoStack((prev) => prev.filter((item) => item.id !== current.id));
      }
      setUndoFeedback({
        type: 'error',
        message: msg,
      });
      scheduleFeedbackClear();
    } finally {
      undoingRef.current = false;
      setUndoing(false);
    }
  }, [navigateTo, refreshSnapshot, scheduleFeedbackClear]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'z'
      ) {
        return;
      }
      if (undoStackRef.current.length === 0 || undoingRef.current) {
        return;
      }
      if (isEditableElement(event.target)) {
        return;
      }
      if (document.querySelector('dialog[open]')) {
        return;
      }
      event.preventDefault();
      void performUndo();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [performUndo]);

  const value = useMemo<AccountUndoContextValue>(
    () => ({
      pendingUndo,
      activeUndo,
      undoFeedback,
      undoing,
      registerDeletedAccount,
      registerUndoAction,
      performUndo,
      dismissUndo,
    }),
    [
      pendingUndo,
      activeUndo,
      undoFeedback,
      undoing,
      registerDeletedAccount,
      registerUndoAction,
      performUndo,
      dismissUndo,
    ],
  );

  return (
    <AccountUndoContext.Provider value={value}>
      {children}
    </AccountUndoContext.Provider>
  );
}

export function useAccountUndo(): AccountUndoContextValue {
  const ctx = useContext(AccountUndoContext);
  if (!ctx) {
    throw new Error('useAccountUndo must be used inside AccountUndoProvider');
  }
  return ctx;
}
