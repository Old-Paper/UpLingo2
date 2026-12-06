import { useEffect, type RefObject } from 'react';
import { isTauriRuntime } from '../api';
import { isEditableElement } from '../state/navigation';

export function useModalDialog(
  dialogRef: RefObject<HTMLDialogElement | null>,
  open: boolean,
): void {
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          dialog.setAttribute('open', '');
        }
      }
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    }
  }, [dialogRef, open]);
}

const WINDOW_SIZE_KEY = 'inchwise.ui.windowSize';
const MIN_WIDTH = 960;
const MIN_HEIGHT = 640;
const FALLBACK_MAX_WIDTH = 1680;
const FALLBACK_MAX_HEIGHT = 1050;

export const REFRESH_REQUEST_EVENT = 'inchwise:refresh-request';

const TOP_BAR_DRAG_MAX_Y = 56;
const NO_DRAG_INTERACTIVE_SELECTOR = [
  'button',
  'a',
  'input',
  'textarea',
  'select',
  'option',
  'summary',
  'label',
  'video',
  'audio',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="tab"]',
  '[role="combobox"]',
  '[role="slider"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="listbox"]',
  '[role="dialog"]',
  '[role="menu"]',
  '[contenteditable="true"]',
  '[data-no-drag]',
  '.sketch-peek-popover',
  '.sketch-refresh-menu',
].join(',');

export function isMacOverlayRuntime(): boolean {
  if (!isTauriRuntime() || typeof navigator === 'undefined') {
    return false;
  }
  return /mac/i.test(navigator.platform || navigator.userAgent);
}

interface SavedWindowSize {
  width: number;
  height: number;
}

function clampToBounds(
  size: SavedWindowSize,
  maxWidth: number,
  maxHeight: number,
): SavedWindowSize {
  const safeMaxW = Math.max(MIN_WIDTH, maxWidth);
  const safeMaxH = Math.max(MIN_HEIGHT, maxHeight);
  return {
    width: Math.round(Math.min(safeMaxW, Math.max(MIN_WIDTH, size.width))),
    height: Math.round(Math.min(safeMaxH, Math.max(MIN_HEIGHT, size.height))),
  };
}

function readSavedWindowSize(): SavedWindowSize | null {
  try {
    const raw = window.localStorage.getItem(WINDOW_SIZE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedWindowSize>;
    if (
      typeof parsed.width === 'number' &&
      typeof parsed.height === 'number' &&
      Number.isFinite(parsed.width) &&
      Number.isFinite(parsed.height) &&
      parsed.width >= MIN_WIDTH &&
      parsed.height >= MIN_HEIGHT
    ) {
      return {
        width: Math.round(parsed.width),
        height: Math.round(parsed.height),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeSavedWindowSize(size: SavedWindowSize): void {
  try {
    window.localStorage.setItem(WINDOW_SIZE_KEY, JSON.stringify(size));
  } catch {
    // ignore storage errors
  }
}

export function useDesktopWindowPolish(options: {
  disabledShortcut?: boolean;
  onFallbackRefresh: () => void;
}) {
  const { disabledShortcut, onFallbackRefresh } = options;

  // Restore & persist Tauri main window size, clamped to the active monitor's logical work area
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    let timer: number | null = null;

    void import('@tauri-apps/api/window')
      .then(async ({ getCurrentWindow, currentMonitor, LogicalSize }) => {
        if (cancelled) return;
        const win = getCurrentWindow();
        const saved = readSavedWindowSize();
        const scale = await win.scaleFactor().catch(() => window.devicePixelRatio || 1);

        if (saved) {
          const monitor = await currentMonitor().catch(() => null);
          const monScale = monitor?.scaleFactor ?? scale ?? 1;
          const workW = monitor
            ? Math.floor(monitor.workArea.size.width / Math.max(1, monScale)) - 24
            : Math.min(FALLBACK_MAX_WIDTH, window.screen?.availWidth || FALLBACK_MAX_WIDTH);
          const workH = monitor
            ? Math.floor(monitor.workArea.size.height / Math.max(1, monScale)) - 24
            : Math.min(FALLBACK_MAX_HEIGHT, window.screen?.availHeight || FALLBACK_MAX_HEIGHT);
          const target = clampToBounds(saved, workW, workH);

          // Skip setSize if the current logical window size already matches within ±4px (zero flicker)
          const curPhysical = await win.innerSize().catch(() => null);
          const curW = curPhysical ? Math.round(curPhysical.width / Math.max(1, scale)) : null;
          const curH = curPhysical ? Math.round(curPhysical.height / Math.max(1, scale)) : null;
          const needsResize =
            curW === null ||
            curH === null ||
            Math.abs(curW - target.width) > 4 ||
            Math.abs(curH - target.height) > 4;
          if (needsResize && !cancelled) {
            await win.setSize(new LogicalSize(target.width, target.height)).catch(() => {});
          }
        }

        unlisten = await win.onResized(({ payload }) => {
          if (cancelled) return;
          if (timer !== null) {
            window.clearTimeout(timer);
          }
          timer = window.setTimeout(async () => {
            const currentScale = await win.scaleFactor().catch(() => scale || 1);
            const logicalW = Math.round(payload.width / Math.max(1, currentScale));
            const logicalH = Math.round(payload.height / Math.max(1, currentScale));
            if (logicalW >= MIN_WIDTH && logicalH >= MIN_HEIGHT) {
              writeSavedWindowSize({ width: logicalW, height: logicalH });
            }
          }, 350);
        });
      })
      .catch(() => {
        // non-Tauri or test environment
      });

    return () => {
      cancelled = true;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      unlisten?.();
    };
  }, []);

  // Enable full-width top-bar window dragging on macOS Overlay titlebar (left, center, and top-right)
  // while leaving every interactive control, menu, input, and open modal dialog untouched.
  useEffect(() => {
    if (!isMacOverlayRuntime()) return;
    let cancelled = false;
    let cachedWindow: { startDragging: () => Promise<void> } | null = null;

    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => {
        if (!cancelled) {
          cachedWindow = getCurrentWindow();
        }
      })
      .catch(() => {
        // non-Tauri or test environment
      });

    const onMouseDown = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.detail > 1) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.clientY < 0 || event.clientY > TOP_BAR_DRAG_MAX_Y) return;
      if (document.querySelector('dialog[open]')) return;

      const target =
        event.target instanceof Element
          ? event.target
          : event.target instanceof Node
            ? event.target.parentElement
            : null;
      if (!target) return;
      // Native Tauri drag regions already invoke startDragging on direct hit.
      if (target.hasAttribute('data-tauri-drag-region')) return;
      if (target.closest(NO_DRAG_INTERACTIVE_SELECTOR)) return;

      if (cachedWindow) {
        event.preventDefault();
        void cachedWindow.startDragging().catch(() => {});
      }
    };

    document.addEventListener('mousedown', onMouseDown);
    return () => {
      cancelled = true;
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, []);

  // Intercept Cmd+R / Ctrl+R: always prevent destructive WebView reload, and only dispatch
  // smooth in-app sync when not typing in form fields or interacting inside an open modal/wizard.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== 'r') return;
      event.preventDefault();
      if (disabledShortcut) return;
      if (isEditableElement(event.target)) return;
      if (document.querySelector('dialog[open]')) return;

      const refreshEv = new CustomEvent(REFRESH_REQUEST_EVENT, { cancelable: true });
      const notHandled = window.dispatchEvent(refreshEv);
      if (notHandled) {
        onFallbackRefresh();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [disabledShortcut, onFallbackRefresh]);
}
