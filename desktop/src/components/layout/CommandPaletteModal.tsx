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
  createPublishSchedule,
  downloadBenchmarkVideo,
  parseBenchmarkVideoLink,
  recordAccountSnapshot,
  searchWorkspaceCorpus,
  type AccountDto,
  type WorkspaceCorpusHitDto,
} from '../../api';
import { fallbackBenchmarkTitle } from '../../domain/benchmark';
import {
  extractShareUrl,
  parsePaletteCommand,
  readRecentPaletteEntries,
  recordRecentPaletteEntry,
  type RecentPaletteEntry,
} from '../../domain/commandParser';
export { extractShareUrl };
import { buildPublishedWorks, getLocalTodayDay } from '../../domain/followerTrends';
import { formatPrimaryShortcut } from '../../domain/shortcuts';
import { REFRESH_REQUEST_EVENT, useModalDialog } from '../../hooks/useDesktopWindowPolish';
import { useNavigation } from '../../state/navigation';
import { useUiPreferences } from '../../state/preferences';
import { useToast } from '../../state/toast';
import { useSchedulePrefill } from '../../state/workbenchDraft';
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
  onAltSelect?: () => void | Promise<void>;
}

export interface CommandPaletteModalProps {
  open: boolean;
  onClose: () => void;
}

export function CommandPaletteModal({ open, onClose }: CommandPaletteModalProps) {
  const { snapshot, refreshSnapshot } = useWorkspace();
  const { globalBrand, navigateTo, openSetupWizard } = useNavigation();
  const { preferences, updatePreferences } = useUiPreferences();
  const { setSchedulePrefill } = useSchedulePrefill();
  const { showToast } = useToast();

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [recentEntries, setRecentEntries] = useState<RecentPaletteEntry[]>([]);
  const [corpusHits, setCorpusHits] = useState<WorkspaceCorpusHitDto[]>([]);
  const corpusSeqRef = useRef(0);

  useModalDialog(dialogRef, open);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    setBusyMessage(null);
    setErrorMessage(null);
    setCorpusHits([]);
    setRecentEntries(readRecentPaletteEntries());
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const todayDay = getLocalTodayDay();
  // Avoid sorting all published works when the palette is closed
  const works = useMemo(() => (open ? buildPublishedWorks(snapshot) : []), [open, snapshot]);
  const accounts = snapshot?.accounts ?? [];
  const benchmarkVideos = snapshot?.benchmarkVideos ?? [];

  const trimmedQuery = query.trim();

  useEffect(() => {
    const seq = ++corpusSeqRef.current;
    if (!open || Array.from(trimmedQuery).length < 2) {
      setCorpusHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void searchWorkspaceCorpus({
        query: trimmedQuery,
        brand: globalBrand,
        limit: 12,
      })
        .then((res) => {
          if (corpusSeqRef.current === seq) {
            setCorpusHits(res);
          }
        })
        .catch(() => {
          if (corpusSeqRef.current === seq) {
            setCorpusHits([]);
          }
        });
    }, 60);
    return () => {
      window.clearTimeout(timer);
    };
  }, [open, trimmedQuery, globalBrand]);
  const extractedUrl = useMemo(() => extractShareUrl(trimmedQuery), [trimmedQuery]);
  const parsedCommand = useMemo(
    () => (open ? parsePaletteCommand(trimmedQuery, accounts, todayDay) : null),
    [open, trimmedQuery, accounts, todayDay],
  );

  const handleRecordFollowersCommand = useCallback(
    async (acc: AccountDto, followersRaw: string, previewCount: number) => {
      setBusyMessage(`正在为「${acc.brand} · ${acc.displayName}」记录今日粉丝快照…`);
      setErrorMessage(null);
      try {
        await recordAccountSnapshot({
          accountId: acc.id,
          date: todayDay,
          followersRaw,
          source: 'manual',
        });
        await refreshSnapshot();
        recordRecentPaletteEntry({ kind: 'account', id: acc.id });
        onClose();
        showToast({
          kind: 'success',
          message: `已记录「${acc.brand} · ${normalizePlatformName(acc.platform)}」今日粉丝 ${previewCount.toLocaleString('zh-CN')}`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMessage(msg);
        showToast({ kind: 'error', message: `记粉失败：${msg}` });
      } finally {
        setBusyMessage(null);
      }
    },
    [todayDay, refreshSnapshot, onClose, showToast],
  );

  const handleQuickCreateSchedule = useCallback(
    async (title: string, scheduledDay: string) => {
      const enabledAccounts = accounts.filter((a) => a.enabled);
      const defaultBrand = enabledAccounts[0]?.brand || accounts[0]?.brand || '默认频道';
      const defaultPlat = enabledAccounts[0]
        ? normalizePlatformName(enabledAccounts[0].platform)
        : 'B站';
      setBusyMessage(`正在创建排期「${title}」…`);
      setErrorMessage(null);
      try {
        await createPublishSchedule({
          title,
          brand: defaultBrand,
          platforms: [defaultPlat],
          scheduledDay,
          status: '待写稿',
        });
        await refreshSnapshot();
        onClose();
        showToast({
          kind: 'success',
          message: `已排期 ${scheduledDay}：「${title}」`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMessage(msg);
        showToast({ kind: 'error', message: `创建排期失败：${msg}` });
      } finally {
        setBusyMessage(null);
      }
    },
    [accounts, refreshSnapshot, onClose, showToast],
  );

  const handleOpenPrefilledScheduleModal = useCallback(
    (title: string, scheduledDay: string) => {
      const enabledAccounts = accounts.filter((a) => a.enabled);
      const defaultBrand = enabledAccounts[0]?.brand || accounts[0]?.brand;
      const defaultPlat = enabledAccounts[0]
        ? normalizePlatformName(enabledAccounts[0].platform)
        : 'B站';
      setSchedulePrefill({
        title,
        brand: defaultBrand,
        platforms: [defaultPlat],
        notes: '',
        benchmarkVideoId: null,
        scheduledDay,
      });
      onClose();
      navigateTo({ tab: 'schedule' });
    },
    [accounts, setSchedulePrefill, onClose, navigateTo],
  );

  const handleOpenShareCard = useCallback(() => {
    onClose();
    navigateTo({ tab: 'today', openShareCard: true });
  }, [onClose, navigateTo]);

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
    if (!open) return [];
    const q = trimmedQuery.toLowerCase();
    const list: PaletteItem[] = [];

    // 1. Parameterized inline commands (记粉 / jf, 排期 / pq, 战报 / 分享)
    if (parsedCommand) {
      if (parsedCommand.kind === 'openShareCard') {
        list.push({
          id: 'cmd-open-share-card',
          group: '参数化指令',
          title: '打开今日创作者增长战报',
          subtitle: '支持复制文字、复制图片与导出 2x 高清 PNG',
          shortcut: '↵',
          navTab: 'today',
          onSelect: handleOpenShareCard,
        });
      } else if (parsedCommand.kind === 'recordFollowers') {
        if (parsedCommand.incompleteHint) {
          list.push({
            id: 'cmd-jf-hint',
            group: '参数化指令 · 记粉',
            title: parsedCommand.incompleteHint,
            subtitle:
              parsedCommand.candidates.length > 0
                ? `匹配到 ${parsedCommand.candidates.length} 个启用账号`
                : '例：记粉 B站 1.28万  或  jf 小红书 8520',
            navTab: 'accounts',
            onSelect: () => {
              inputRef.current?.focus();
            },
          });
        } else if (parsedCommand.previewCount !== null) {
          // Multi-account disambiguation: ALWAYS list every matching account, never silently write the first
          const multi = parsedCommand.candidates.length > 1;
          for (const acc of parsedCommand.candidates) {
            const plat = normalizePlatformName(acc.platform);
            list.push({
              id: `cmd-jf-${acc.id}`,
              group: multi
                ? `参数化指令 · 请选择要记粉的账号 (${parsedCommand.candidates.length})`
                : '参数化指令 · 极速记粉',
              title: `记录今日粉丝快照：${acc.brand} · ${plat}（${acc.displayName || plat}）→ ${parsedCommand.previewCount.toLocaleString('zh-CN')}`,
              subtitle: `日期 ${todayDay} · 原始输入「${parsedCommand.followersRaw}」`,
              shortcut: '↵',
              platform: plat,
              onSelect: () =>
                handleRecordFollowersCommand(
                  acc,
                  parsedCommand.followersRaw,
                  parsedCommand.previewCount!,
                ),
            });
          }
        }
        return list;
      } else if (parsedCommand.kind === 'createSchedule') {
        if (parsedCommand.incompleteHint) {
          list.push({
            id: 'cmd-pq-hint',
            group: '参数化指令 · 排期',
            title: parsedCommand.incompleteHint,
            subtitle: `默认日期：${parsedCommand.dayLabel}`,
            navTab: 'schedule',
            onSelect: () => {
              inputRef.current?.focus();
            },
          });
        } else {
          list.push({
            id: 'cmd-pq-direct',
            group: '参数化指令 · 极速排期',
            title: `创建排期（${parsedCommand.dayLabel}）：「${parsedCommand.title}」`,
            subtitle: `↵ 直接创建待写稿排期 · ${formatPrimaryShortcut('↵')} 打开排期弹窗补充多平台`,
            shortcut: '↵',
            navTab: 'schedule',
            onSelect: () =>
              handleQuickCreateSchedule(parsedCommand.title, parsedCommand.scheduledDay),
            onAltSelect: () =>
              handleOpenPrefilledScheduleModal(
                parsedCommand.title,
                parsedCommand.scheduledDay,
              ),
          });
          list.push({
            id: 'cmd-pq-modal',
            group: '参数化指令 · 极速排期',
            title: `打开排期弹窗补充多平台：「${parsedCommand.title}」`,
            subtitle: `预填日期 ${parsedCommand.dayLabel}`,
            shortcut: formatPrimaryShortcut('↵'),
            navTab: 'schedule',
            onSelect: () =>
              handleOpenPrefilledScheduleModal(
                parsedCommand.title,
                parsedCommand.scheduledDay,
              ),
          });
        }
        return list;
      }
    }

    if (extractedUrl) {
      list.push({
        id: 'quick-add-url',
        group: '链接直投',
        title: '解析链接并加入对标拉片台',
        subtitle: extractedUrl,
        shortcut: '↵',
        navTab: 'benchmarks',
        onSelect: () => handleQuickAddBenchmarkUrl(extractedUrl),
      });
    }

    // Validated Recent Items LRU on empty query (skips deleted/stale entries)
    if (!q && recentEntries.length > 0) {
      for (const entry of recentEntries) {
        if (entry.kind === 'work') {
          const w = works.find((item) => `${item.accountId}::${item.id}` === entry.id || item.id === entry.id);
          if (!w) continue;
          list.push({
            id: `recent-work-${w.accountId}-${w.id}`,
            group: '最近正在处理',
            title: w.title,
            subtitle: `复盘 · ${w.platform} · ${w.accountName}`,
            platform: w.platform,
            onSelect: () => {
              recordRecentPaletteEntry({ kind: 'work', id: `${w.accountId}::${w.id}` });
              onClose();
              navigateTo({
                tab: 'review',
                selectedAccountId: w.accountId,
                selectedWorkId: w.id,
              });
            },
          });
        } else if (entry.kind === 'benchmark') {
          const v = benchmarkVideos.find((item) => item.id === entry.id);
          if (!v) continue;
          const plat = normalizePlatformName(v.platform);
          list.push({
            id: `recent-bench-${v.id}`,
            group: '最近正在处理',
            title: fallbackBenchmarkTitle(v),
            subtitle: `拉片 · ${plat}${v.author ? ` · ${v.author}` : ''}`,
            platform: plat,
            onSelect: () => {
              recordRecentPaletteEntry({ kind: 'benchmark', id: v.id });
              onClose();
              navigateTo({
                tab: 'benchmarks',
                selectedBenchmarkVideoId: v.id,
              });
            },
          });
        } else if (entry.kind === 'account') {
          const acc = accounts.find((item) => item.id === entry.id);
          if (!acc) continue;
          const plat = normalizePlatformName(acc.platform);
          list.push({
            id: `recent-acc-${acc.id}`,
            group: '最近正在处理',
            title: `${acc.brand} · ${acc.displayName || plat}`,
            subtitle: `账号 · ${plat}`,
            platform: plat,
            onSelect: () => {
              recordRecentPaletteEntry({ kind: 'account', id: acc.id });
              onClose();
              navigateTo({
                tab: 'accounts',
                selectedBrand: acc.brand,
                selectedAccountId: acc.id,
              });
            },
          });
        }
      }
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
        id: 'act-share-card',
        group: '快捷操作',
        title: '打开今日创作者增长战报',
        subtitle: '生成 Bento 战报卡，支持复制文字/图片与导出 PNG',
        navTab: 'today',
        onSelect: handleOpenShareCard,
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

    // Match accounts (short-circuit once limit is reached)
    const accLimit = q ? 8 : 4;
    let accAdded = 0;
    for (const acc of accounts) {
      if (accAdded >= accLimit) break;
      if (!matchesQuery(acc.brand, acc.platform, acc.displayName)) continue;
      accAdded += 1;
      const plat = normalizePlatformName(acc.platform);
      list.push({
        id: `acc-${acc.id}`,
        group: '账号矩阵',
        title: `${acc.brand} · ${acc.displayName || plat}`,
        subtitle: plat,
        platform: plat,
        onSelect: () => {
          recordRecentPaletteEntry({ kind: 'account', id: acc.id });
          onClose();
          navigateTo({
            tab: 'accounts',
            selectedBrand: acc.brand,
            selectedAccountId: acc.id,
          });
        },
      });
    }

    // Match published works (short-circuit once limit is reached instead of scanning all N works)
    const workLimit = q ? 10 : 5;
    let workAdded = 0;
    for (const w of works) {
      if (workAdded >= workLimit) break;
      if (!matchesQuery(w.title, w.platform, w.accountName, w.brand)) continue;
      workAdded += 1;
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
          recordRecentPaletteEntry({ kind: 'work', id: `${w.accountId}::${w.id}` });
          onClose();
          navigateTo({
            tab: 'review',
            selectedAccountId: w.accountId,
            selectedWorkId: w.id,
          });
        },
      });
    }

    // Match benchmark videos (short-circuit once limit is reached)
    const benchLimit = q ? 8 : 3;
    let benchAdded = 0;
    for (const v of benchmarkVideos) {
      if (benchAdded >= benchLimit) break;
      if (!matchesQuery(fallbackBenchmarkTitle(v), v.author, v.platform, v.notes)) continue;
      benchAdded += 1;
      const plat = normalizePlatformName(v.platform);
      list.push({
        id: `bench-${v.id}`,
        group: '对标拉片库',
        title: fallbackBenchmarkTitle(v),
        subtitle: [plat, v.author].filter(Boolean).join(' · '),
        platform: plat,
        onSelect: () => {
          recordRecentPaletteEntry({ kind: 'benchmark', id: v.id });
          onClose();
          navigateTo({
            tab: 'benchmarks',
            selectedBenchmarkVideoId: v.id,
          });
        },
      });
    }

    for (const hit of corpusHits) {
      const plat = hit.platform ? normalizePlatformName(hit.platform) : undefined;
      const shortcutText =
        typeof hit.timestampSec === 'number' && Number.isFinite(hit.timestampSec)
          ? `${String(Math.floor(hit.timestampSec / 60)).padStart(2, '0')}:${String(Math.floor(hit.timestampSec % 60)).padStart(2, '0')}`
          : undefined;
      list.push({
        id: hit.id,
        group: '全库金句 / 评论 / 笔记命中',
        title: `${hit.title} · ${hit.snippet}`,
        subtitle: hit.subtitle,
        shortcut: shortcutText,
        platform: plat,
        navTab: hit.targetTab === 'benchmarks' ? 'benchmarks' : 'review',
        onSelect: () => {
          onClose();
          if (hit.targetTab === 'benchmarks' && hit.benchmarkVideoId) {
            navigateTo({
              tab: 'benchmarks',
              selectedBenchmarkVideoId: hit.benchmarkVideoId,
              selectedBenchmarkTimestampSec: hit.timestampSec ?? null,
            });
          } else {
            navigateTo({
              tab: 'review',
              selectedAccountId: hit.accountId ?? undefined,
              selectedWorkId: hit.workId ?? undefined,
              reviewFocusSection: hit.focusSection === 'comments' ? 'comments' : null,
            });
          }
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
    corpusHits,
    extractedUrl,
    handleOpenPrefilledScheduleModal,
    handleOpenShareCard,
    handleQuickAddBenchmarkUrl,
    handleQuickCreateSchedule,
    handleRecordFollowersCommand,
    navigateTo,
    onClose,
    open,
    openSetupWizard,
    parsedCommand,
    preferences.themeOverride,
    recentEntries,
    todayDay,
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
        if ((e.metaKey || e.ctrlKey) && picked.onAltSelect) {
          void picked.onAltSelect();
        } else {
          void picked.onSelect();
        }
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
          placeholder="搜索作品/账号，粘贴视频链接，或输入「记粉 B站 1.28万」「排期 明天 选题」…"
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
            <div
              key={groupName}
              className="sketch-palette-group"
              data-testid={
                groupName === '全库金句 / 评论 / 笔记命中' ? 'cmdk-corpus-group' : undefined
              }
            >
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
        <span>↑↓ 选择 · ↵ 执行 · 支持「记粉 / jf」「排期 / pq」「战报」与链接直投</span>
        <span className="tabular-nums">{formatPrimaryShortcut('K')}</span>
      </div>
    </dialog>
  );
}
