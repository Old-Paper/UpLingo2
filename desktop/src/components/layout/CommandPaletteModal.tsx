import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  addBenchmarkVideo,
  downloadBenchmarkVideo,
  parseBenchmarkVideoLink,
} from '../../api';
import { fallbackBenchmarkTitle } from '../../domain/benchmark';
import { buildPublishedWorks } from '../../domain/followerTrends';
import { formatPrimaryShortcut } from '../../domain/shortcuts';
import { REFRESH_REQUEST_EVENT } from '../../hooks/useDesktopWindowPolish';
import { useNavigation } from '../../state/navigation';
import { useUiPreferences } from '../../state/preferences';
import { useWorkspace } from '../../state/workspace';
import {
  NavGlyphTile,
  PlatformLogo,
  formatCompactNumber,
  normalizePlatformName,
} from '../sketchbook';

interface PaletteItem {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  shortcut?: string;
  platform?: string;
  navTab?: 'today' | 'schedule' | 'review' | 'accounts' | 'benchmarks' | 'settings';
  onSelect: () => void | Promise<void>;
}

export interface CommandPaletteModalProps {
  open: boolean;
  onClose: () => void;
}

export function CommandPaletteModal({ open, onClose }: CommandPaletteModalProps) {
  const { snapshot } = useWorkspace();
  const { navigateTo, openSetupWizard } = useNavigation();
  const { preferences, updatePreferences } = useUiPreferences();

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setBusyMessage(null);
      setErrorMessage(null);
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          dialog.setAttribute('open', '');
        }
      }
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    }
  }, [open]);

  const works = useMemo(() => buildPublishedWorks(snapshot), [snapshot]);
  const accounts = snapshot?.accounts ?? [];
  const benchmarkVideos = snapshot?.benchmarkVideos ?? [];

  const trimmedQuery = query.trim();
  const looksLikeUrl = /^https?:\/\/\S+/i.test(trimmedQuery);

  const handleQuickAddBenchmarkUrl = useCallback(
    async (rawUrl: string) => {
      setBusyMessage('正在解析视频链接并加入对标拉片库…');
      setErrorMessage(null);
      try {
        const parsed = await parseBenchmarkVideoLink(rawUrl);
        const normPlatform = normalizePlatformName(parsed.platform);
        const created = await addBenchmarkVideo({
          platform: normPlatform,
          sourceUrl: parsed.url,
          canonicalId: parsed.canonicalId,
        });
        if (created.downloadState !== 'ready') {
          void downloadBenchmarkVideo(created.id).catch(() => {});
        }
        onClose();
        navigateTo({
          tab: 'benchmarks',
          selectedBenchmarkVideoId: created.id,
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyMessage(null);
      }
    },
    [navigateTo, onClose],
  );

  const items = useMemo<PaletteItem[]>(() => {
    const q = trimmedQuery.toLowerCase();
    const list: PaletteItem[] = [];

    if (looksLikeUrl) {
      list.push({
        id: 'quick-add-url',
        group: '链接直投',
        title: '解析链接并加入对标拉片台',
        subtitle: trimmedQuery,
        shortcut: '↵',
        navTab: 'benchmarks',
        onSelect: () => handleQuickAddBenchmarkUrl(trimmedQuery),
      });
    }

    const coreActions: PaletteItem[] = [
      {
        id: 'act-sync',
        group: '快捷操作',
        title: '同步全部账号最新数据',
        subtitle: '自动编排网关或已登录账号采集',
        shortcut: formatPrimaryShortcut('R'),
        navTab: 'today',
        onSelect: () => {
          onClose();
          navigateTo({ tab: 'today' });
          requestAnimationFrame(() => {
            window.dispatchEvent(new CustomEvent(REFRESH_REQUEST_EVENT, { cancelable: true }));
          });
        },
      },
      {
        id: 'nav-today',
        group: '工作台导航',
        title: '前往「今天」总览看板',
        subtitle: '全平台粉丝增长趋势与今日动态',
        shortcut: formatPrimaryShortcut('1'),
        navTab: 'today',
        onSelect: () => {
          onClose();
          navigateTo({ tab: 'today' });
        },
      },
      {
        id: 'nav-schedule',
        group: '工作台导航',
        title: '前往「排期」发布日历',
        subtitle: '月历与双周选题排期、拖拽改期与自动对账',
        shortcut: formatPrimaryShortcut('2'),
        navTab: 'schedule',
        onSelect: () => {
          onClose();
          navigateTo({ tab: 'schedule' });
        },
      },
      {
        id: 'nav-review',
        group: '工作台导航',
        title: '前往「复盘」作品诊断',
        subtitle: '中位数基线、同龄曲线与观众评论洞察',
        shortcut: formatPrimaryShortcut('3'),
        navTab: 'review',
        onSelect: () => {
          onClose();
          navigateTo({ tab: 'review' });
        },
      },
      {
        id: 'nav-accounts',
        group: '工作台导航',
        title: '前往「账号」品牌矩阵',
        subtitle: '管理 8 平台连接、手工录入与 CSV 导入',
        shortcut: formatPrimaryShortcut('4'),
        navTab: 'accounts',
        onSelect: () => {
          onClose();
          navigateTo({ tab: 'accounts' });
        },
      },
      {
        id: 'nav-benchmarks',
        group: '工作台导航',
        title: '前往「对标」视频拉片台',
        subtitle: '倍速逐帧打点、交互逐字稿与 AI 5 模块拆解',
        shortcut: formatPrimaryShortcut('5'),
        navTab: 'benchmarks',
        onSelect: () => {
          onClose();
          navigateTo({ tab: 'benchmarks' });
        },
      },
      {
        id: 'act-theme',
        group: '快捷操作',
        title:
          preferences.themeOverride === 'dark'
            ? '切换为浅色纸张外观'
            : '切换为深色石墨外观',
        subtitle: `当前：${
          preferences.themeOverride === 'system'
            ? '跟随系统'
            : preferences.themeOverride === 'dark'
              ? '深色'
              : '浅色'
        }`,
        navTab: 'settings',
        onSelect: () => {
          const next = preferences.themeOverride === 'dark' ? 'light' : 'dark';
          updatePreferences({ themeOverride: next });
          onClose();
        },
      },
      {
        id: 'nav-settings-conn',
        group: '快捷操作',
        title: '配置数据源与 AI 密钥',
        subtitle: 'Monid / TikHub 额度与 DeepSeek 模型设置',
        shortcut: formatPrimaryShortcut(','),
        navTab: 'settings',
        onSelect: () => {
          onClose();
          navigateTo({ tab: 'settings', settingsSection: 'connections' });
        },
      },
      {
        id: 'act-wizard',
        group: '快捷操作',
        title: '打开密钥连接引导向导',
        navTab: 'settings',
        onSelect: () => {
          onClose();
          openSetupWizard(1);
        },
      },
    ];

    const matchesQuery = (...fields: Array<string | null | undefined>) => {
      if (!q) return true;
      return fields.some((f) => f && f.toLowerCase().includes(q));
    };

    // Match accounts
    const matchedAccounts = accounts
      .filter((acc) => matchesQuery(acc.brand, acc.platform, acc.displayName))
      .slice(0, q ? 8 : 4);
    for (const acc of matchedAccounts) {
      const plat = normalizePlatformName(acc.platform);
      list.push({
        id: `acc-${acc.id}`,
        group: '账号矩阵',
        title: `${acc.brand} · ${acc.displayName || plat}`,
        subtitle: plat,
        platform: plat,
        onSelect: () => {
          onClose();
          navigateTo({
            tab: 'accounts',
            selectedBrand: acc.brand,
            selectedAccountId: acc.id,
          });
        },
      });
    }

    // Match published works
    const matchedWorks = works
      .filter((w) => matchesQuery(w.title, w.platform, w.accountName, w.brand))
      .slice(0, q ? 10 : 5);
    for (const w of matchedWorks) {
      list.push({
        id: `work-${w.accountId}-${w.id}`,
        group: '作品复盘',
        title: w.title,
        subtitle: [
          w.platform,
          w.accountName,
          w.publishedDay,
          w.views !== null ? `▶ ${formatCompactNumber(w.views)}` : null,
        ]
          .filter(Boolean)
          .join(' · '),
        platform: w.platform,
        onSelect: () => {
          onClose();
          navigateTo({
            tab: 'review',
            selectedAccountId: w.accountId,
            selectedWorkId: w.id,
          });
        },
      });
    }

    // Match benchmark videos
    const matchedBenchmarks = benchmarkVideos
      .filter((v) =>
        matchesQuery(fallbackBenchmarkTitle(v), v.author, v.platform, v.notes),
      )
      .slice(0, q ? 8 : 3);
    for (const v of matchedBenchmarks) {
      const plat = normalizePlatformName(v.platform);
      list.push({
        id: `bench-${v.id}`,
        group: '对标拉片库',
        title: fallbackBenchmarkTitle(v),
        subtitle: [plat, v.author].filter(Boolean).join(' · '),
        platform: plat,
        onSelect: () => {
          onClose();
          navigateTo({
            tab: 'benchmarks',
            selectedBenchmarkVideoId: v.id,
          });
        },
      });
    }

    for (const act of coreActions) {
      if (matchesQuery(act.title, act.subtitle, act.group)) {
        list.push(act);
      }
    }

    return list;
  }, [
    accounts,
    benchmarkVideos,
    handleQuickAddBenchmarkUrl,
    looksLikeUrl,
    navigateTo,
    onClose,
    openSetupWizard,
    preferences.themeOverride,
    trimmedQuery,
    updatePreferences,
    works,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [trimmedQuery]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-palette-idx="${activeIndex}"]`,
    );
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex]);

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (items.length > 0) {
        setActiveIndex((prev) => (prev + 1) % items.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length > 0) {
        setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const picked = items[activeIndex];
      if (picked && !busyMessage) {
        void picked.onSelect();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  // Group items preserving order
  const grouped = useMemo(() => {
    const map = new Map<string, Array<{ item: PaletteItem; flatIndex: number }>>();
    items.forEach((item, idx) => {
      const bucket = map.get(item.group) ?? [];
      bucket.push({ item, flatIndex: idx });
      map.set(item.group, bucket);
    });
    return Array.from(map.entries());
  }, [items]);

  return (
    <dialog
      ref={dialogRef}
      className="sketch-dialog sketch-palette-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="command-palette-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) {
          onClose();
        }
      }}
      onKeyDown={handleKeyDown}
    >
      <h2 id={titleId} className="visually-hidden">
        全局命令与快速跳转面板
      </h2>

      <div className="sketch-palette-search-bar">
        <svg
          width="15"
          height="15"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          style={{ color: 'var(--sketch-ink-muted)', flexShrink: 0 }}
        >
          <circle cx="7" cy="7" r="4.8" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.7 10.7L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <input
          ref={inputRef}
          type="text"
          className="sketch-palette-input"
          placeholder="搜索作品、账号、页面，或直接粘贴视频链接加入拉片库…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="命令面板搜索"
          data-testid="command-palette-input"
        />
        <kbd className="sketch-kbd">ESC</kbd>
      </div>

      {busyMessage ? (
        <div className="sketch-palette-notice" role="status">
          {busyMessage}
        </div>
      ) : null}

      {errorMessage ? (
        <div className="sketch-palette-notice sketch-palette-notice--error" role="alert">
          {errorMessage}
        </div>
      ) : null}

      <div
        ref={listRef}
        className="sketch-palette-list sketch-scrollable"
        role="listbox"
        aria-label="匹配结果"
        data-testid="command-palette-results"
      >
        {grouped.length === 0 ? (
          <div className="sketch-palette-empty">
            没有匹配「{trimmedQuery}」的作品、账号或命令。粘贴视频链接可一键加入拉片库。
          </div>
        ) : (
          grouped.map(([groupName, entries]) => (
            <div key={groupName} className="sketch-palette-group">
              <div className="sketch-palette-group-title">{groupName}</div>
              {entries.map(({ item, flatIndex }) => {
                const selected = flatIndex === activeIndex;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-palette-idx={flatIndex}
                    data-selected={selected ? 'true' : 'false'}
                    className="sketch-palette-item"
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={() => void item.onSelect()}
                    data-testid={`palette-item-${item.id}`}
                  >
                    <span className="sketch-palette-item-leading">
                      {item.platform ? (
                        <PlatformLogo platform={item.platform} size={16} />
                      ) : item.navTab ? (
                        <NavGlyphTile tab={item.navTab} active={selected} />
                      ) : null}
                      <span className="sketch-palette-item-texts">
                        <span className="sketch-palette-item-title">{item.title}</span>
                        {item.subtitle ? (
                          <span className="sketch-palette-item-sub">{item.subtitle}</span>
                        ) : null}
                      </span>
                    </span>
                    {item.shortcut ? (
                      <kbd className="sketch-kbd tabular-nums">{item.shortcut}</kbd>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>

      <div className="sketch-palette-footer">
        <span>↑↓ 选择 · ↵ 执行 · 粘贴抖音/B站/小红书/YouTube 链接直达拉片</span>
        <span className="tabular-nums">{formatPrimaryShortcut('K')}</span>
      </div>
    </dialog>
  );
}
