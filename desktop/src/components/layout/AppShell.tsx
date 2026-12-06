import { useEffect, useRef } from 'react';
import { isTauriRuntime, openLocalDirectory, setTrayVisible } from '../../api';
import { formatPrimaryShortcut } from '../../domain/shortcuts';
import { isMacOverlayRuntime, useDesktopWindowPolish } from '../../hooks/useDesktopWindowPolish';
import { createPreloadableLazy } from '../../hooks/usePreloadableLazy';
import { TodayPage } from '../../pages/TodayPage';
import { useAccountUndo } from '../../state/accountUndo';
import { useNavigation } from '../../state/navigation';
import { useUiPreferences, type NavTab } from '../../state/preferences';
import { useToast } from '../../state/toast';
import { useWorkspace } from '../../state/workspace';
import { startDesktopSystemThemeSync } from '../../styles/desktopSystemTheme';
import { PageBackdrop, SketchButton } from '../sketchbook';
import { Sidebar } from './Sidebar';
import { StartupDiagnosticBanner } from './StartupDiagnosticBanner';

const scheduleLazy = createPreloadableLazy(() =>
  import('../../pages/SchedulePage').then((m) => m.SchedulePage),
);
const reviewLazy = createPreloadableLazy(() =>
  import('../../pages/ReviewPage').then((m) => m.ReviewPage),
);
const accountsLazy = createPreloadableLazy(() =>
  import('../../pages/AccountsPage').then((m) => m.AccountsPage),
);
const benchmarkLazy = createPreloadableLazy(() =>
  import('../../pages/BenchmarkPage').then((m) => m.BenchmarkPage),
);
const settingsLazy = createPreloadableLazy(() =>
  import('../../pages/SettingsPage').then((m) => m.SettingsPage),
);
const byokWizardLazy = createPreloadableLazy(() =>
  import('../onboarding/ByokWizardModal').then((m) => m.ByokWizardModal),
);
const commandPaletteLazy = createPreloadableLazy(() =>
  import('./CommandPaletteModal').then((m) => m.CommandPaletteModal),
);

const LazySchedulePage = scheduleLazy.Component;
const LazyReviewPage = reviewLazy.Component;
const LazyAccountsPage = accountsLazy.Component;
const LazyBenchmarkPage = benchmarkLazy.Component;
const LazySettingsPage = settingsLazy.Component;
const LazyByokWizardModal = byokWizardLazy.Component;
const LazyCommandPaletteModal = commandPaletteLazy.Component;

let hasPreheatedChunks = false;

export function preloadWorkbenchChunks(): void {
  if (hasPreheatedChunks) return;
  hasPreheatedChunks = true;
  void Promise.allSettled([
    scheduleLazy.preload(),
    reviewLazy.preload(),
    accountsLazy.preload(),
    benchmarkLazy.preload(),
    settingsLazy.preload(),
    byokWizardLazy.preload(),
    commandPaletteLazy.preload(),
  ]);
}

const SPLIT_STUDIO_TABS = new Set<NavTab>(['schedule', 'review', 'accounts', 'benchmarks']);

export function AppShell() {
  const {
    activeTab,
    isSetupWizardOpen,
    isCommandPaletteOpen,
    closeCommandPalette,
    navigateTo,
  } = useNavigation();
  const { preferences } = useUiPreferences();
  const { refreshSnapshot, isDemoMode, exitDemoMode } = useWorkspace();
  const { activeUndo, undoFeedback, undoing, performUndo, dismissUndo } = useAccountUndo();
  const { toasts, exportNotice, dismissToast, dismissExportNotice } = useToast();
  const hasSyncedTrayVisibilityRef = useRef(false);

  const handleExitDemoToAccounts = async () => {
    await exitDemoMode();
    navigateTo({ tab: 'accounts' });
  };

  const macOverlay = isMacOverlayRuntime();
  const viewportLayout = SPLIT_STUDIO_TABS.has(activeTab) ? 'split' : 'flow';

  useDesktopWindowPolish({
    disabledShortcut: isSetupWizardOpen || isCommandPaletteOpen,
    onFallbackRefresh: () => {
      void refreshSnapshot();
    },
  });

  // Sync initial tray icon visibility on Tauri startup only when explicitly disabled
  useEffect(() => {
    if (hasSyncedTrayVisibilityRef.current) {
      return;
    }
    hasSyncedTrayVisibilityRef.current = true;
    if (isTauriRuntime() && !preferences.trayIconEnabled) {
      void setTrayVisible(false).catch(() => {});
    }
  }, [preferences.trayIconEnabled]);

  useEffect(() => startDesktopSystemThemeSync().stop, []);

  // Idle-preheat non-first-paint tab & modal chunks after initial paint completes
  useEffect(() => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(() => {
        preloadWorkbenchChunks();
      }, { timeout: 600 });
      return () => {
        win.cancelIdleCallback?.(idleId);
      };
    }
    const timer = window.setTimeout(() => {
      preloadWorkbenchChunks();
    }, 150);
    return () => {
      window.clearTimeout(timer);
    };
  }, []);

  // Cold-start onboarding is non-blocking (rendered as a calm inline bar on TodayPage);
  // users can open ByokWizardModal on demand via "去配置密钥…" or Settings.

  const renderPage = () => {
    switch (activeTab) {
      case 'today':
        return <TodayPage />;
      case 'schedule':
        return <LazySchedulePage />;
      case 'review':
        return <LazyReviewPage />;
      case 'accounts':
        return <LazyAccountsPage />;
      case 'benchmarks':
        return <LazyBenchmarkPage />;
      case 'settings':
        return <LazySettingsPage />;
    }
  };

  return (
    <div
      className="sketch-app-shell"
      data-mac-overlay={macOverlay ? 'true' : 'false'}
    >
      <Sidebar macOverlay={macOverlay} />
      <main
        className={
          viewportLayout === 'flow'
            ? 'sketch-main-viewport sketch-scrollable'
            : 'sketch-main-viewport sketch-main-viewport--split'
        }
        data-layout={viewportLayout}
      >
        <PageBackdrop tab={activeTab} layout={viewportLayout}>
          {macOverlay ? (
            <div
              className="sketch-mac-drag-strip"
              data-tauri-drag-region
              aria-hidden="true"
            />
          ) : null}
          {isDemoMode ? (
            <div
              className="sketch-demo-banner"
              role="status"
              data-testid="demo-mode-banner"
            >
              <span className="sketch-demo-banner-text">
                <strong>示例模式</strong> · 当前展示内置演示数据，所有编辑仅留存内存，不会写入你的本地工作区。
              </span>
              <div className="sketch-demo-banner-actions">
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => void handleExitDemoToAccounts()}
                  data-testid="demo-connect-first-btn"
                >
                  + 连接我的首个账号
                </SketchButton>
                <SketchButton
                  variant="inline"
                  size="sm"
                  onClick={() => void exitDemoMode()}
                  data-testid="exit-demo-workspace-btn"
                >
                  退出示例
                </SketchButton>
              </div>
            </div>
          ) : null}
          <StartupDiagnosticBanner />
          <div key={activeTab} className="sketch-page-enter" data-layout={viewportLayout}>
            {renderPage()}
          </div>
        </PageBackdrop>
      </main>
      <LazyByokWizardModal />
      <LazyCommandPaletteModal
        open={isCommandPaletteOpen && !isSetupWizardOpen}
        onClose={closeCommandPalette}
      />

      {!isSetupWizardOpen &&
      (activeUndo || undoFeedback || toasts.length > 0 || Boolean(exportNotice)) ? (
        <div
          className="sketch-toast-region"
          role="region"
          aria-label="操作通知"
          data-testid="global-undo-toast-region"
        >
          {exportNotice ? (
            <div
              className="sketch-toast sketch-toast--ok sketch-export-floating-card"
              role="status"
              aria-live="polite"
              data-testid="export-floating-card"
            >
              {exportNotice.thumbnailDataUrl ? (
                <img
                  src={exportNotice.thumbnailDataUrl}
                  alt={exportNotice.fileName}
                  className="sketch-export-floating-thumb"
                />
              ) : null}
              <div className="sketch-export-floating-body">
                <div className="sketch-export-floating-title">已导出 · {exportNotice.fileName}</div>
                {exportNotice.savedPath ? (
                  <div className="sketch-export-floating-path" title={exportNotice.savedPath}>
                    {exportNotice.savedPath}
                  </div>
                ) : null}
                <div className="sketch-toast-actions">
                  {exportNotice.savedPath ? (
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      data-testid="export-floating-open-dir-btn"
                      onClick={() => {
                        const dir = exportNotice.savedPath?.replace(/[/\\][^/\\]+$/, '') || '';
                        if (dir) {
                          void openLocalDirectory(dir);
                        }
                      }}
                    >
                      打开所在文件夹
                    </SketchButton>
                  ) : null}
                  {exportNotice.onRecopy ? (
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      data-testid="export-floating-recopy-btn"
                      onClick={() => {
                        void exportNotice.onRecopy?.();
                      }}
                    >
                      再次复制
                    </SketchButton>
                  ) : null}
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    data-testid="export-floating-close-btn"
                    onClick={dismissExportNotice}
                  >
                    关闭
                  </SketchButton>
                </div>
              </div>
            </div>
          ) : null}
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`sketch-toast ${
                toast.kind === 'error'
                  ? 'sketch-toast--error'
                  : toast.kind === 'success'
                    ? 'sketch-toast--ok'
                    : ''
              }`}
              role={toast.kind === 'error' ? 'alert' : 'status'}
              aria-live={toast.kind === 'error' ? 'assertive' : 'polite'}
              data-testid={`global-toast-${toast.kind}`}
            >
              <span className="sketch-toast-text">{toast.message}</span>
              <div className="sketch-toast-actions">
                {toast.actionLabel && toast.onAction ? (
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    onClick={() => {
                      void Promise.resolve(toast.onAction?.()).finally(() =>
                        dismissToast(toast.id),
                      );
                    }}
                    data-testid="global-toast-action-btn"
                  >
                    {toast.actionLabel}
                  </SketchButton>
                ) : null}
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => dismissToast(toast.id)}
                  aria-label="关闭通知"
                  data-testid="global-toast-dismiss-btn"
                >
                  关闭
                </SketchButton>
              </div>
            </div>
          ))}

          {activeUndo ? (
            <div
              className="sketch-toast"
              role="status"
              aria-live="polite"
              data-testid="account-undo-toast"
            >
              <span className="sketch-toast-text">{activeUndo.toastText}</span>
              <div className="sketch-toast-actions">
                <SketchButton
                  variant="primaryInk"
                  size="sm"
                  onClick={() => void performUndo()}
                  disabled={undoing}
                  data-testid="account-undo-btn"
                >
                  {undoing ? '撤销中…' : `撤销 (${formatPrimaryShortcut('Z')})`}
                </SketchButton>
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={dismissUndo}
                  disabled={undoing}
                  aria-label="关闭通知"
                  data-testid="account-undo-dismiss"
                >
                  关闭
                </SketchButton>
              </div>
            </div>
          ) : null}

          {undoFeedback ? (
            <div
              className={`sketch-toast ${
                undoFeedback.type === 'error' ? 'sketch-toast--error' : 'sketch-toast--ok'
              }`}
              role={undoFeedback.type === 'error' ? 'alert' : 'status'}
              aria-live={undoFeedback.type === 'error' ? 'assertive' : 'polite'}
              data-testid="account-undo-feedback"
            >
              <span className="sketch-toast-text">{undoFeedback.message}</span>
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={dismissUndo}
                aria-label="关闭通知"
              >
                关闭
              </SketchButton>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
