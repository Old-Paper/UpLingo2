import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { subscribeTrayNavigate, subscribeTrayNavigateAccount } from '../api';
import {
  readUiPreferences,
  updateUiPreferences,
  type NavTab,
} from './preferences';
import { useOptionalWorkspace } from './workspace';

export type SettingsSection = 'general' | 'appearance' | 'connections' | 'advanced';
export type AccountsFocusSection = 'detail' | 'pending' | 'sidecar';

export interface NavigationTarget {
  tab: NavTab;
  selectedBrand?: string | null;
  selectedAccountId?: string | null;
  selectedWorkId?: string | null;
  selectedBenchmarkVideoId?: string | null;
  selectedBenchmarkTimestampSec?: number | null;
  reviewFocusSection?: 'comments' | null;
  selectedScheduleDay?: string | null;
  selectedScheduleBrand?: string | null;
  openShareCard?: boolean;
  settingsSection?: SettingsSection;
  accountsFocus?: AccountsFocusSection | null;
}

export interface PendingScheduleFocus {
  day?: string | null;
  brand?: string | null;
}

export interface AppNavigationContextValue {
  activeTab: NavTab;
  globalBrand: string | null;
  setGlobalBrand: (brand: string | null) => void;
  selectedBrand: string | null;
  selectedAccountId: string | null;
  selectedWorkId: string | null;
  selectedBenchmarkVideoId: string | null;
  pendingBenchmarkTimestampSec: number | null;
  clearPendingBenchmarkTimestampSec: () => void;
  pendingReviewFocusSection: 'comments' | null;
  clearPendingReviewFocusSection: () => void;
  pendingScheduleFocus: PendingScheduleFocus | null;
  clearPendingScheduleFocus: () => void;
  pendingOpenShareCard: boolean;
  clearPendingOpenShareCard: () => void;
  settingsSection: SettingsSection;
  accountsFocus: AccountsFocusSection | null;
  navigateTo: (target: NavigationTarget) => void;
  openSetupWizard: (initialStep?: 1 | 2) => void;
  closeSetupWizard: () => void;
  isSetupWizardOpen: boolean;
  wizardInitialStep: 1 | 2;
  isCommandPaletteOpen: boolean;
  openCommandPalette: () => void;
  closeCommandPalette: () => void;
  toggleCommandPalette: () => void;
}

const NavigationContext = createContext<AppNavigationContextValue | null>(null);

const SHORTCUT_TAB_MAP: Record<string, NavTab> = {
  '1': 'today',
  '2': 'schedule',
  '3': 'review',
  '4': 'accounts',
  '5': 'benchmarks',
  ',': 'settings',
};

export function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

const HASH_TAB_MAP: Record<string, NavTab> = {
  today: 'today',
  schedule: 'schedule',
  review: 'review',
  accounts: 'accounts',
  benchmarks: 'benchmarks',
  benchmark: 'benchmarks',
  settings: 'settings',
};

export function parseTabFromLocationHash(): NavTab | null {
  if (typeof window === 'undefined') return null;
  const raw = window.location.hash.replace(/^#\/?/, '').split('?')[0]?.trim().toLowerCase();
  if (!raw) return null;
  return HASH_TAB_MAP[raw] ?? null;
}

export function NavigationProvider({
  children,
  initialTab,
}: {
  children: ReactNode;
  initialTab?: NavTab;
}) {
  const workspace = useOptionalWorkspace();
  const snapshot = workspace?.snapshot ?? null;
  const [activeTab, setActiveTab] = useState<NavTab>(
    () => initialTab ?? parseTabFromLocationHash() ?? readUiPreferences().activeTab,
  );
  const [globalBrand, setGlobalBrandState] = useState<string | null>(
    () => readUiPreferences().globalBrand,
  );
  const [selectedBrand, setSelectedBrand] = useState<string | null>(null);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);
  const [selectedBenchmarkVideoId, setSelectedBenchmarkVideoId] = useState<string | null>(null);
  const [pendingBenchmarkTimestampSec, setPendingBenchmarkTimestampSec] = useState<number | null>(
    null,
  );
  const [pendingReviewFocusSection, setPendingReviewFocusSection] = useState<'comments' | null>(
    null,
  );
  const [pendingScheduleFocus, setPendingScheduleFocus] =
    useState<PendingScheduleFocus | null>(null);
  const [pendingOpenShareCard, setPendingOpenShareCard] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general');
  const [accountsFocus, setAccountsFocus] = useState<AccountsFocusSection | null>(null);
  const [isSetupWizardOpen, setIsSetupWizardOpen] = useState(false);
  const [wizardInitialStep, setWizardInitialStep] = useState<1 | 2>(1);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);

  const setGlobalBrand = useCallback((brand: string | null) => {
    const clean = brand?.trim() || null;
    setGlobalBrandState(clean);
    updateUiPreferences({ globalBrand: clean });
    if (clean) {
      setSelectedBrand(clean);
    }
  }, []);

  useEffect(() => {
    if (!snapshot || !globalBrand) return;
    const brands = new Set<string>();
    for (const acc of snapshot.accounts) {
      const b = acc.brand.trim();
      if (b) brands.add(b);
    }
    if (brands.size < 2 || !brands.has(globalBrand)) {
      setGlobalBrand(null);
    }
  }, [snapshot, globalBrand, setGlobalBrand]);

  const clearPendingScheduleFocus = useCallback(() => {
    setPendingScheduleFocus(null);
  }, []);

  const clearPendingOpenShareCard = useCallback(() => {
    setPendingOpenShareCard(false);
  }, []);

  const clearPendingBenchmarkTimestampSec = useCallback(() => {
    setPendingBenchmarkTimestampSec(null);
  }, []);

  const clearPendingReviewFocusSection = useCallback(() => {
    setPendingReviewFocusSection(null);
  }, []);

  const navigateTo = useCallback((target: NavigationTarget) => {
    setActiveTab(target.tab);
    updateUiPreferences({ activeTab: target.tab });
    if (target.selectedBrand !== undefined) {
      setSelectedBrand(target.selectedBrand);
    }
    if (target.selectedAccountId !== undefined) {
      setSelectedAccountId(target.selectedAccountId);
    }
    if (target.selectedWorkId !== undefined) {
      setSelectedWorkId(target.selectedWorkId);
    }
    if (target.selectedBenchmarkVideoId !== undefined) {
      setSelectedBenchmarkVideoId(target.selectedBenchmarkVideoId);
    }
    if (target.selectedBenchmarkTimestampSec !== undefined) {
      setPendingBenchmarkTimestampSec(target.selectedBenchmarkTimestampSec);
    }
    if (target.reviewFocusSection !== undefined) {
      setPendingReviewFocusSection(target.reviewFocusSection);
    }
    if (
      target.selectedScheduleDay !== undefined ||
      target.selectedScheduleBrand !== undefined
    ) {
      setPendingScheduleFocus({
        day: target.selectedScheduleDay,
        brand: target.selectedScheduleBrand,
      });
    }
    if (target.openShareCard) {
      setPendingOpenShareCard(true);
    }
    if (target.settingsSection !== undefined) {
      setSettingsSection(target.settingsSection);
    }
    if (target.accountsFocus !== undefined) {
      setAccountsFocus(target.accountsFocus);
    } else if (target.tab !== 'accounts') {
      setAccountsFocus(null);
    }
  }, []);

  const openSetupWizard = useCallback((initialStep: 1 | 2 = 1) => {
    setIsCommandPaletteOpen(false);
    setWizardInitialStep(initialStep);
    setIsSetupWizardOpen(true);
  }, []);

  const closeSetupWizard = useCallback(() => {
    setIsSetupWizardOpen(false);
  }, []);

  const openCommandPalette = useCallback(() => {
    if (!isSetupWizardOpen) {
      setIsCommandPaletteOpen(true);
    }
  }, [isSetupWizardOpen]);

  const closeCommandPalette = useCallback(() => {
    setIsCommandPaletteOpen(false);
  }, []);

  const toggleCommandPalette = useCallback(() => {
    if (isSetupWizardOpen) return;
    setIsCommandPaletteOpen((prev) => !prev);
  }, [isSetupWizardOpen]);

  useEffect(() => {
    if (initialTab) return;
    const onHashChange = () => {
      const next = parseTabFromLocationHash();
      if (next) {
        navigateTo({ tab: next });
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
    };
  }, [initialTab, navigateTo]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key.toLowerCase() === 'k') {
        if (isSetupWizardOpen) return;
        event.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
        return;
      }
      if (isSetupWizardOpen || isCommandPaletteOpen || isEditableElement(event.target)) {
        return;
      }
      const nextTab = SHORTCUT_TAB_MAP[event.key];
      if (!nextTab) {
        return;
      }
      event.preventDefault();
      navigateTo({ tab: nextTab });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isSetupWizardOpen, isCommandPaletteOpen, navigateTo]);

  useEffect(() => {
    let active = true;
    let unlistenAccount: (() => void) | undefined;
    let unlistenTab: (() => void) | undefined;
    void subscribeTrayNavigateAccount((payload) => {
      if (!active) return;
      setIsSetupWizardOpen(false);
      setIsCommandPaletteOpen(false);
      navigateTo({
        tab: 'accounts',
        selectedBrand: payload.brand ?? null,
        selectedAccountId: payload.accountId ?? null,
      });
    })
      .then((fn) => {
        if (active) {
          unlistenAccount = fn;
        } else {
          fn();
        }
      })
      .catch(() => {
        // Non-blocking outside runtime
      });

    void subscribeTrayNavigate((payload) => {
      if (!active) return;
      const targetTab = HASH_TAB_MAP[(payload.tab || '').trim().toLowerCase()];
      if (!targetTab) return;
      setIsSetupWizardOpen(false);
      setIsCommandPaletteOpen(false);
      if (payload.brand !== undefined) {
        setGlobalBrand(payload.brand ?? null);
      }
      navigateTo({
        tab: targetTab,
        selectedBrand: payload.brand ?? undefined,
        selectedScheduleBrand: targetTab === 'schedule' ? payload.brand ?? null : undefined,
        selectedScheduleDay: targetTab === 'schedule' ? payload.day ?? null : undefined,
      });
    })
      .then((fn) => {
        if (active) {
          unlistenTab = fn;
        } else {
          fn();
        }
      })
      .catch(() => {
        // Non-blocking outside runtime
      });

    return () => {
      active = false;
      unlistenAccount?.();
      unlistenTab?.();
    };
  }, [navigateTo]);

  const value = useMemo<AppNavigationContextValue>(
    () => ({
      activeTab,
      globalBrand,
      setGlobalBrand,
      selectedBrand,
      selectedAccountId,
      selectedWorkId,
      selectedBenchmarkVideoId,
      pendingBenchmarkTimestampSec,
      clearPendingBenchmarkTimestampSec,
      pendingReviewFocusSection,
      clearPendingReviewFocusSection,
      pendingScheduleFocus,
      clearPendingScheduleFocus,
      pendingOpenShareCard,
      clearPendingOpenShareCard,
      settingsSection,
      accountsFocus,
      navigateTo,
      openSetupWizard,
      closeSetupWizard,
      isSetupWizardOpen,
      wizardInitialStep,
      isCommandPaletteOpen,
      openCommandPalette,
      closeCommandPalette,
      toggleCommandPalette,
    }),
    [
      activeTab,
      globalBrand,
      setGlobalBrand,
      selectedBrand,
      selectedAccountId,
      selectedWorkId,
      selectedBenchmarkVideoId,
      pendingBenchmarkTimestampSec,
      clearPendingBenchmarkTimestampSec,
      pendingReviewFocusSection,
      clearPendingReviewFocusSection,
      pendingScheduleFocus,
      clearPendingScheduleFocus,
      pendingOpenShareCard,
      clearPendingOpenShareCard,
      settingsSection,
      accountsFocus,
      navigateTo,
      openSetupWizard,
      closeSetupWizard,
      isSetupWizardOpen,
      wizardInitialStep,
      isCommandPaletteOpen,
      openCommandPalette,
      closeCommandPalette,
      toggleCommandPalette,
    ],
  );

  return (
    <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>
  );
}

export function useNavigation(): AppNavigationContextValue {
  const ctx = useContext(NavigationContext);
  if (!ctx) {
    throw new Error('useNavigation must be used inside NavigationProvider');
  }
  return ctx;
}
