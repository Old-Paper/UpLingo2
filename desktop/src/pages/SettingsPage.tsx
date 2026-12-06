import { useId, useRef, type KeyboardEvent } from 'react';
import {
  AdvancedSettingsTab,
  AppearanceSettingsTab,
  ConnectionsSettingsTab,
  GeneralSettingsTab,
} from '../components/settings';
import { useNavigation, type SettingsSection } from '../state/navigation';

const SECTION_TABS: ReadonlyArray<{ id: SettingsSection; label: string }> = [
  { id: 'general', label: '通用' },
  { id: 'appearance', label: '外观' },
  { id: 'connections', label: '数据源与密钥' },
  { id: 'advanced', label: '高级与备份' },
];

export function SettingsPage() {
  const { settingsSection, navigateTo } = useNavigation();
  const tabIdPrefix = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleTabKeyDown = (idx: number, e: KeyboardEvent<HTMLButtonElement>) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') {
      nextIdx = (idx + 1) % SECTION_TABS.length;
    } else if (e.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + SECTION_TABS.length) % SECTION_TABS.length;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = SECTION_TABS.length - 1;
    }
    if (nextIdx === null) return;
    e.preventDefault();
    const nextSec = SECTION_TABS[nextIdx];
    navigateTo({ tab: 'settings', settingsSection: nextSec.id });
    tabRefs.current[nextIdx]?.focus();
  };

  return (
    <section
      aria-labelledby="settings-page-title"
      className="sketch-settings-container"
      style={{ display: 'flex', flexDirection: 'column', gap: '16px', maxWidth: '820px' }}
    >
      <header className="sketch-page-header">
        <div>
          <h1 id="settings-page-title" className="sketch-page-title">
            设置
          </h1>
        </div>
      </header>

      <div
        className="sketch-segmented-group"
        role="tablist"
        aria-label="设置分组"
        style={{ alignSelf: 'flex-start' }}
      >
        {SECTION_TABS.map((sec, idx) => {
          const selected = settingsSection === sec.id;
          return (
            <button
              key={sec.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              id={`${tabIdPrefix}-tab-${sec.id}`}
              type="button"
              role="tab"
              className="sketch-segmented-btn"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => navigateTo({ tab: 'settings', settingsSection: sec.id })}
              onKeyDown={(e) => handleTabKeyDown(idx, e)}
              data-testid={`settings-tab-${sec.id}`}
            >
              {sec.label}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`${tabIdPrefix}-panel-${settingsSection}`}
        aria-labelledby={`${tabIdPrefix}-tab-${settingsSection}`}
      >
        {settingsSection === 'general' ? <GeneralSettingsTab /> : null}
        {settingsSection === 'appearance' ? <AppearanceSettingsTab /> : null}
        {settingsSection === 'connections' ? <ConnectionsSettingsTab /> : null}
        {settingsSection === 'advanced' ? <AdvancedSettingsTab /> : null}
      </div>
    </section>
  );
}
