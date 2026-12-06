import { useMemo, type CSSProperties } from 'react';
import { formatPrimaryShortcut } from '../../domain/shortcuts';
import { useNavigation } from '../../state/navigation';
import {
  DEFAULT_UI_PREFERENCES,
  useUiPreferences,
  type NavTab,
} from '../../state/preferences';
import { useWorkspace } from '../../state/workspace';
import { NavGlyphTile, SplitPaneResizer } from '../sketchbook';

interface NavEntry {
  tab: NavTab;
  label: string;
  shortcut: string;
}

const PRIMARY_NAV_ITEMS: readonly NavEntry[] = [
  { tab: 'today', label: '今天', shortcut: formatPrimaryShortcut('1') },
  { tab: 'schedule', label: '排期', shortcut: formatPrimaryShortcut('2') },
  { tab: 'review', label: '复盘', shortcut: formatPrimaryShortcut('3') },
  { tab: 'accounts', label: '账号', shortcut: formatPrimaryShortcut('4') },
  { tab: 'benchmarks', label: '对标', shortcut: formatPrimaryShortcut('5') },
];

const SETTINGS_NAV_ITEM: NavEntry = {
  tab: 'settings',
  label: '设置',
  shortcut: formatPrimaryShortcut(','),
};

const SEARCH_SHORTCUT = formatPrimaryShortcut('K');

export interface SidebarProps {
  macOverlay?: boolean;
}

export function Sidebar({ macOverlay = false }: SidebarProps) {
  const { activeTab, globalBrand, setGlobalBrand, navigateTo, openCommandPalette } =
    useNavigation();
  const { snapshot } = useWorkspace();
  const { preferences, updatePreferences } = useUiPreferences();

  const availableBrands = useMemo(() => {
    const set = new Set<string>();
    for (const acc of snapshot?.accounts ?? []) {
      const b = acc.brand.trim();
      if (b) set.add(b);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [snapshot?.accounts]);
  const effectiveGlobalBrand =
    globalBrand && availableBrands.includes(globalBrand) ? globalBrand : null;

  const collapsed = preferences.sidebarCollapsed;
  const activePrimaryIndex = PRIMARY_NAV_ITEMS.findIndex((i) => i.tab === activeTab);

  // Reserve >= 78px when collapsed under macOS Overlay titlebar so native traffic lights never collide with the sidebar divider
  const collapsedWidthPx = macOverlay ? 78 : 56;

  const renderNavItem = (item: NavEntry, hasSlidingPill: boolean) => {
    const isActive = activeTab === item.tab;
    return (
      <li key={item.tab} className="sketch-nav-li">
        <button
          type="button"
          className={
            hasSlidingPill
              ? 'sketch-nav-item-btn sketch-nav-item-btn--sliding'
              : 'sketch-nav-item-btn'
          }
          aria-current={isActive ? 'page' : undefined}
          aria-label={collapsed ? item.label : undefined}
          title={`${item.label} (${item.shortcut})`}
          onClick={() => navigateTo({ tab: item.tab })}
          data-testid={`nav-item-${item.tab}`}
        >
          <span className="sketch-nav-item-leading">
            <NavGlyphTile tab={item.tab} active={isActive} />
            {!collapsed ? (
              <span className="sketch-nav-item-label">{item.label}</span>
            ) : null}
          </span>
          {!collapsed ? (
            <span className="sketch-nav-shortcut tabular-nums" aria-hidden="true">
              {item.shortcut}
            </span>
          ) : null}
        </button>
      </li>
    );
  };

  return (
    <aside
      className="sketch-sidebar"
      style={{
        width: collapsed ? `${collapsedWidthPx}px` : `${preferences.sidebarWidth}px`,
      }}
      data-collapsed={collapsed ? 'true' : 'false'}
      data-mac-overlay={macOverlay ? 'true' : 'false'}
      data-testid="app-sidebar"
    >
      <div>
        {macOverlay && collapsed ? (
          <>
            <div className="sketch-mac-drag-cap" data-tauri-drag-region aria-hidden="true" />
            <div className="sketch-sidebar-top-bar sketch-sidebar-top-bar--collapsed">
              <button
                type="button"
                className="sketch-sidebar-collapse-btn"
                aria-expanded={false}
                aria-label="展开侧栏"
                title="展开侧栏"
                onClick={() => updatePreferences({ sidebarCollapsed: false })}
                data-testid="sidebar-collapse-toggle"
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <rect
                    x="1.75"
                    y="2.75"
                    width="12.5"
                    height="10.5"
                    rx="2.2"
                    stroke="currentColor"
                    strokeWidth="1.3"
                  />
                  <line
                    x1="6"
                    y1="2.75"
                    x2="6"
                    y2="13.25"
                    stroke="currentColor"
                    strokeWidth="1.3"
                  />
                </svg>
              </button>
            </div>
          </>
        ) : (
          <div
            className="sketch-sidebar-top-bar"
            data-mac-overlay={macOverlay ? 'true' : 'false'}
          >
            <div
              className="sketch-sidebar-drag-fill"
              data-tauri-drag-region={macOverlay ? '' : undefined}
              aria-hidden="true"
            />
            <button
              type="button"
              className="sketch-sidebar-collapse-btn"
              aria-expanded={!collapsed}
              aria-label={collapsed ? '展开侧栏' : '折叠侧栏'}
              title={collapsed ? '展开侧栏' : '折叠侧栏'}
              onClick={() => updatePreferences({ sidebarCollapsed: !collapsed })}
              data-testid="sidebar-collapse-toggle"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect
                  x="1.75"
                  y="2.75"
                  width="12.5"
                  height="10.5"
                  rx="2.2"
                  stroke="currentColor"
                  strokeWidth="1.3"
                />
                <line
                  x1="6"
                  y1="2.75"
                  x2="6"
                  y2="13.25"
                  stroke="currentColor"
                  strokeWidth="1.3"
                />
              </svg>
            </button>
          </div>
        )}

        {/* Search & Link Drop Trigger */}
        <div style={{ marginBottom: 6 }}>
          <button
            type="button"
            className="sketch-sidebar-cmdk-btn"
            aria-label={`打开命令与搜索面板 (${SEARCH_SHORTCUT})`}
            title={`搜索作品、账号、命令或粘贴链接加入拉片库 (${SEARCH_SHORTCUT})`}
            onClick={openCommandPalette}
            data-testid="sidebar-command-palette-btn"
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="7" cy="7" r="4.6" stroke="currentColor" strokeWidth="1.4" />
                <path
                  d="M10.5 10.5L13.8 13.8"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
              </svg>
              {!collapsed ? <span className="sketch-sidebar-cmdk-label">搜索 / 贴链接</span> : null}
            </span>
            {!collapsed ? (
              <kbd className="sketch-kbd tabular-nums" aria-hidden="true">
                {SEARCH_SHORTCUT}
              </kbd>
            ) : null}
          </button>
        </div>

        {!collapsed && availableBrands.length >= 2 ? (
          <div className="sketch-sidebar-brand-wrap" data-testid="sidebar-brand-switcher-wrap">
            <select
              className="sketch-select sketch-sidebar-brand-select"
              aria-label="全局品牌切换"
              value={effectiveGlobalBrand ?? ''}
              onChange={(e) => setGlobalBrand(e.target.value || null)}
              data-testid="sidebar-brand-switcher"
            >
              <option value="">全部品牌</option>
              {availableBrands.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <nav aria-label="主导航">
          <ul
            className="sketch-nav-list sketch-nav-list--primary"
            style={
              {
                '--nav-active-idx': Math.max(0, activePrimaryIndex),
              } as CSSProperties
            }
          >
            <span
              className="sketch-nav-indicator"
              aria-hidden="true"
              data-visible={activePrimaryIndex >= 0 ? 'true' : 'false'}
            />
            {PRIMARY_NAV_ITEMS.map((item) => renderNavItem(item, true))}
          </ul>
        </nav>
      </div>

      <div className="sketch-sidebar-footer">
        <nav aria-label="系统设置">
          <ul className="sketch-nav-list">
            {renderNavItem(SETTINGS_NAV_ITEM, false)}
          </ul>
        </nav>
      </div>

      {!collapsed ? (
        <SplitPaneResizer
          width={preferences.sidebarWidth}
          minWidth={180}
          maxWidth={220}
          defaultWidth={DEFAULT_UI_PREFERENCES.sidebarWidth}
          ariaLabel="拖动调整侧栏宽度"
          onChange={(w) => updatePreferences({ sidebarWidth: w })}
          onReset={() =>
            updatePreferences({ sidebarWidth: DEFAULT_UI_PREFERENCES.sidebarWidth })
          }
        />
      ) : null}
    </aside>
  );
}
