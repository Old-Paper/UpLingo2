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

export type ToastKind = 'success' | 'info' | 'error';

export interface ToastItem {
  id: string;
  kind: ToastKind;
  message: string;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
  /** Duration in ms before auto-dismiss; null means persistent until closed. */
  durationMs: number | null;
}

export interface ShowToastOptions {
  kind?: ToastKind;
  message: string;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
  durationMs?: number | null;
}

export interface ExportFloatingNotice {
  id: string;
  fileName: string;
  savedPath: string | null;
  thumbnailDataUrl: string | null;
  onRecopy?: () => void | Promise<void>;
}

export interface ToastContextValue {
  toasts: ToastItem[];
  exportNotice: ExportFloatingNotice | null;
  showToast: (options: ShowToastOptions) => string;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
  showExportNotice: (notice: Omit<ExportFloatingNotice, 'id'>) => void;
  dismissExportNotice: () => void;
}

const DEFAULT_SUCCESS_DURATION_MS = 4000;
const DEFAULT_EXPORT_NOTICE_DURATION_MS = 6000;
const MAX_VISIBLE_TOASTS = 4;

const NOOP_TOAST_CONTEXT: ToastContextValue = {
  toasts: [],
  exportNotice: null,
  showToast: () => '',
  dismissToast: () => {},
  clearToasts: () => {},
  showExportNotice: () => {},
  dismissExportNotice: () => {},
};

const ToastContext = createContext<ToastContextValue>(NOOP_TOAST_CONTEXT);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [exportNotice, setExportNotice] = useState<ExportFloatingNotice | null>(null);
  const timersRef = useRef<Map<string, number>>(new Map());
  const exportTimerRef = useRef<number | null>(null);
  const seqRef = useRef(0);

  const clearTimer = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
  }, []);

  const dismissExportNotice = useCallback(() => {
    if (exportTimerRef.current !== null) {
      window.clearTimeout(exportTimerRef.current);
      exportTimerRef.current = null;
    }
    setExportNotice(null);
  }, []);

  const showExportNotice = useCallback(
    (notice: Omit<ExportFloatingNotice, 'id'>) => {
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
      }
      const id = `export-${Date.now()}-${++seqRef.current}`;
      setExportNotice({ ...notice, id });
      exportTimerRef.current = window.setTimeout(() => {
        exportTimerRef.current = null;
        setExportNotice(null);
      }, DEFAULT_EXPORT_NOTICE_DURATION_MS);
    },
    [],
  );

  const dismissToast = useCallback(
    (id: string) => {
      clearTimer(id);
      setToasts((prev) => prev.filter((item) => item.id !== id));
    },
    [clearTimer],
  );

  const clearToasts = useCallback(() => {
    for (const timer of timersRef.current.values()) {
      window.clearTimeout(timer);
    }
    timersRef.current.clear();
    setToasts([]);
    dismissExportNotice();
  }, [dismissExportNotice]);

  const showToast = useCallback(
    (options: ShowToastOptions): string => {
      const kind: ToastKind = options.kind ?? 'success';
      const id = `toast-${Date.now()}-${++seqRef.current}`;
      const durationMs =
        options.durationMs !== undefined
          ? options.durationMs
          : kind === 'error'
            ? null
            : DEFAULT_SUCCESS_DURATION_MS;

      const item: ToastItem = {
        id,
        kind,
        message: options.message,
        actionLabel: options.actionLabel,
        onAction: options.onAction,
        durationMs,
      };

      setToasts((prev) => {
        const next = [...prev, item];
        if (next.length > MAX_VISIBLE_TOASTS) {
          const evicted = next.slice(0, next.length - MAX_VISIBLE_TOASTS);
          for (const e of evicted) clearTimer(e.id);
          return next.slice(-MAX_VISIBLE_TOASTS);
        }
        return next;
      });

      if (durationMs !== null && durationMs > 0) {
        const timer = window.setTimeout(() => {
          timersRef.current.delete(id);
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }, durationMs);
        timersRef.current.set(id, timer);
      }

      return id;
    },
    [clearTimer],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
        exportTimerRef.current = null;
      }
    };
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({
      toasts,
      exportNotice,
      showToast,
      dismissToast,
      clearToasts,
      showExportNotice,
      dismissExportNotice,
    }),
    [
      toasts,
      exportNotice,
      showToast,
      dismissToast,
      clearToasts,
      showExportNotice,
      dismissExportNotice,
    ],
  );

  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
}

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}
