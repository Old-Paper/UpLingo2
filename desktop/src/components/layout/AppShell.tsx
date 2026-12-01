import { useEffect, useRef } from 'react';
import { isTauriRuntime, setTrayVisible } from '../../api';
import { formatPrimaryShortcut } from '../../domain/shortcuts';
import { isMacOverlayRuntime, useDesktopWindowPolish } from '../../hooks/useDesktopWindowPolish';
import { AccountsPage } from '../../pages/AccountsPage';
import { BenchmarkPage } from '../../pages/BenchmarkPage';
import { ReviewPage } from '../../pages/ReviewPage';
import { SchedulePage } from '../../pages/SchedulePage';
import { SettingsPage } from '../../pages/SettingsPage';
import { TodayPage } from '../../pages/TodayPage';
import { useAccountUndo } from '../../state/accountUndo';
import { useNavigation } from '../../state/navigation';
import { useUiPreferences, type NavTab } from '../../state/preferences';
import { useWorkspace } from '../../state/workspace';
import { startDesktopSystemThemeSync } from '../../styles/desktopSystemTheme';
import { ByokWizardModal } from '../onboarding';
import { PageBackdrop, SketchButton } from '../sketchbook';
import { CommandPaletteModal } from './CommandPaletteModal';
import { Sidebar } from './Sidebar';
import { StartupDiagnosticBanner } from './StartupDiagnosticBanner';

const SPLIT_STUDIO_TABS = new Set<NavTab>(['schedule', 'review', 'accounts', 'benchmarks']);

export function AppShell() {
  const {
    activeTab,
    openSetupWizard,
    isSetupWizardOpen,
    isCommandPaletteOpen,
    closeCommandPalette,
  } = useNavigation();
  const { preferences } = useUiPreferences();
  const { snapshot, loading, refreshSnapshot } = useWorkspace();
  const { pendingUndo, undoFeedback, undoing, performUndo, dismissUndo } = useAccountUndo();
  const hasAutoPromptedRef = useRef(false);
  const hasSyncedTrayVisibilityRef = useRef(false);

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

  // Auto-open 2-step BYOK onboarding wizard on first launch when neither gateway is configured
  useEffect(() => {
    if (hasAutoPromptedRef.current || loading || !snapshot) {
      return;
    }
    if (!snapshot.startupStatus.ready) {
      return;
    }
    hasAutoPromptedRef.current = true;
    const { monid, tikhub } = snapshot.credentialsStatus;
    if (!preferences.onboardingCompleted && !monid.configured && !tikhub.configured) {
      openSetupWizard(1);
    }
  }, [loading, snapshot, preferences.onboardingCompleted, openSetupWizard]);

  const renderPage = () => {
    switch (activeTab) {
      case 'today':
        return <TodayPage />;
      case 'schedule':
        return <SchedulePage />;
      case 'review':
        return <ReviewPage />;
      case 'accounts':
        return <AccountsPage />;
      case 'benchmarks':
        return <BenchmarkPage />;
      case 'settings':
        return <SettingsPage />;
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
          <StartupDiagnosticBanner />
          <div key={activeTab} className="sketch-page-enter" data-layout={viewportLayout}>
            {renderPage()}
          </div>
        </PageBackdrop>
      </main>
      <ByokWizardModal />
      <CommandPaletteModal
        open={isCommandPaletteOpen && !isSetupWizardOpen}
        onClose={closeCommandPalette}
      />

      {!isSetupWizardOpen && (pendingUndo || undoFeedback) ? (
        <div
          className="sketch-toast-region"
          role="region"
          aria-label="操作通知"
          data-testid="global-undo-toast-region"
        >
          {pendingUndo ? (
            <div
              className="sketch-toast"
              role="status"
              aria-live="polite"
              data-testid="account-undo-toast"
            >
              <span className="sketch-toast-text">
                已删除账号「{pendingUndo.displayName}」及其关联快照
              </span>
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
