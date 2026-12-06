import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  analyzeBenchmarkStructure,
  cancelBenchmarkTranscribe,
  transcribeBenchmarkVideo,
  type BenchmarkVideoDto,
  type TranscribeProgressEvent,
} from '../../api';
import { useToast } from '../../state/toast';
import { KeySetupPrompt, SketchButton, SketchCard } from '../sketchbook';
import {
  BENCHMARK_NOTE_STARTERS,
  extractBenchmarkTimestamps,
  formatClock,
} from '../../domain/benchmark';
import { formatPrimaryShortcut } from '../../domain/shortcuts';

export type StudyTab = 'notes' | 'transcript' | 'ai';
export type StudySaveStatus = 'idle' | 'typing' | 'saving' | 'saved' | 'error';

interface ParsedTranscriptLine {
  raw: string;
  seconds: number | null;
  clockLabel: string | null;
  body: string;
  estimated: boolean;
}

const MAX_CLAUSE_SPLIT_CHARS = 60;

function splitClauseLines(sentence: string): string[] {
  const clean = sentence.trim();
  if (!clean) return [];
  const chars = Array.from(clean);
  if (chars.length <= MAX_CLAUSE_SPLIT_CHARS) return [clean];

  const out: string[] = [];
  let start = 0;
  const total = chars.length;
  while (start < total) {
    if (total - start <= MAX_CLAUSE_SPLIT_CHARS) {
      const tail = chars.slice(start).join('').trim();
      if (tail) out.push(tail);
      break;
    }
    const targetEnd = Math.min(total, start + MAX_CLAUSE_SPLIT_CHARS);
    const minSearch = start + 18;
    let splitAt = -1;
    for (let i = targetEnd - 1; i >= minSearch; i--) {
      if ('，；,;'.includes(chars[i])) {
        splitAt = i + 1;
        break;
      }
    }
    if (splitAt < 0) {
      for (let i = targetEnd - 1; i >= minSearch; i--) {
        if (/\s/.test(chars[i])) {
          splitAt = i + 1;
          break;
        }
      }
    }
    const endIdx = splitAt > start ? splitAt : targetEnd;
    const piece = chars.slice(start, endIdx).join('').trim();
    if (piece) out.push(piece);
    start = endIdx;
    while (start < total && /\s/.test(chars[start])) start++;
  }
  return out;
}

function splitPlainParagraphsToSentences(rawLines: string[]): string[] {
  const sentences: string[] = [];
  for (const line of rawLines) {
    const chars = Array.from(line.trim());
    let buf = '';
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      buf += ch;
      const isCjkEnd = '。！？!?'.includes(ch);
      const next = chars[i + 1];
      const prev = i > 0 ? chars[i - 1] : '';
      const isAsciiPeriodEnd =
        ch === '.' &&
        !(/\d/.test(prev) && next !== undefined && /\d/.test(next)) &&
        (next === undefined || /\s|["'”」)]/.test(next));
      if (isCjkEnd || isAsciiPeriodEnd) {
        const piece = buf.trim();
        if (piece) sentences.push(piece);
        buf = '';
      }
    }
    const rem = buf.trim();
    if (rem) sentences.push(rem);
  }
  const normalized: string[] = [];
  for (const s of sentences) {
    if (/^[\s。！？!?.,，；;"”」]+$/.test(s)) {
      if (normalized.length > 0) {
        normalized[normalized.length - 1] += s;
      }
      continue;
    }
    normalized.push(...splitClauseLines(s));
  }
  return normalized;
}

function parseTranscriptLines(
  transcript: string,
  durationSeconds?: number | null,
): ParsedTranscriptLine[] {
  const lines = transcript
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const timePrefixRe =
    /^[\[(【]?(\d{1,3}):(\d{2})(?::(\d{2}))?(?:\s*[-–~]\s*\d{1,3}:\d{2}(?::\d{2})?)?[\])】]?\s*(.*)$/;

  const parsedExplicit = lines.map((raw): ParsedTranscriptLine => {
    const m = timePrefixRe.exec(raw);
    if (!m) {
      return { raw, seconds: null, clockLabel: null, body: raw, estimated: false };
    }
    const a = Number(m[1]);
    const b = Number(m[2]);
    const c = m[3] !== undefined ? Number(m[3]) : null;
    if ((c !== null && (b >= 60 || c >= 60)) || (c === null && b >= 60)) {
      return { raw, seconds: null, clockLabel: null, body: raw, estimated: false };
    }
    const sec = c !== null ? a * 3600 + b * 60 + c : a * 60 + b;
    return {
      raw,
      seconds: sec,
      clockLabel: formatClock(sec),
      body: m[4]?.trim() || raw,
      estimated: false,
    };
  });

  if (parsedExplicit.some((l) => l.seconds !== null)) {
    return parsedExplicit;
  }

  // Legacy plain-text transcript without timestamps: split cleanly into sentences and estimate timing by duration
  const sentences = splitPlainParagraphsToSentences(lines);
  if (sentences.length === 0) return parsedExplicit;
  const effDur =
    typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0
      ? durationSeconds
      : 0;
  if (effDur <= 0) {
    return sentences.map((s) => ({
      raw: s,
      seconds: null,
      clockLabel: null,
      body: s,
      estimated: false,
    }));
  }

  const weights = sentences.map((s) => Math.max(1, s.replace(/\s+/g, '').length));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  let accWeight = 0;
  return sentences.map((s, idx) => {
    const rawSec =
      totalWeight > 0 ? Math.floor((effDur * accWeight) / totalWeight) : 0;
    const clampedSec = Math.min(Math.max(0, rawSec), Math.max(0, Math.floor(effDur) - 1));
    accWeight += weights[idx];
    return {
      raw: s,
      seconds: clampedSec,
      clockLabel: formatClock(clampedSec),
      body: s,
      estimated: true,
    };
  });
}

export interface ParsedAiModule {
  moduleNumber: number;
  indexLabel: string;
  heading: string;
  body: string;
  startSeconds: number | null;
  endSeconds: number | null;
  /** Time-bound modules 1–4 map onto the timeline scrubber; module 5 (checklist) does not. */
  isTimelineBand: boolean;
}

function parseClockToSeconds(mmOrHh: string, ssOrMm: string, ssOpt?: string): number | null {
  const a = Number(mmOrHh);
  const b = Number(ssOrMm);
  const c = ssOpt !== undefined ? Number(ssOpt) : null;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (c !== null) {
    if (!Number.isFinite(c) || b >= 60 || c >= 60) return null;
    return a * 3600 + b * 60 + c;
  }
  if (b >= 60) return null;
  return a * 60 + b;
}

function extractTimeRangeAnchor(text: string): {
  startSeconds: number | null;
  endSeconds: number | null;
} {
  const rangeRe =
    /[\[【(（]?\b(\d{1,2}):(\d{2})(?::(\d{2}))?\s*[-–~—至]\s*(\d{1,2}):(\d{2})(?::(\d{2}))?[\]】)）]?/;
  const rm = rangeRe.exec(text);
  if (rm) {
    const start = parseClockToSeconds(rm[1], rm[2], rm[3]);
    const end = parseClockToSeconds(rm[4], rm[5], rm[6]);
    if (start !== null) {
      return {
        startSeconds: start,
        endSeconds: end !== null && end > start ? end : null,
      };
    }
  }
  const singleRe = /[\[【(（](\d{1,2}):(\d{2})(?::(\d{2}))?[\]】)）]/;
  const sm = singleRe.exec(text);
  if (sm) {
    const start = parseClockToSeconds(sm[1], sm[2], sm[3]);
    if (start !== null) {
      return { startSeconds: start, endSeconds: null };
    }
  }
  return { startSeconds: null, endSeconds: null };
}

function splitInlineHeadingAndBody(rawLine: string): {
  heading: string;
  inlineBody: string;
} {
  const cleaned = rawLine.replace(/\*\*/g, '').trim();
  // Prefer full-width Chinese colon `：` or ASCII `: ` (never splitting `mm:ss` timestamps).
  const colonMatch = /^(.*?)([：]|:\s+)(.+)$/.exec(cleaned);
  if (colonMatch) {
    const lhs = colonMatch[1].replace(/[:：]\s*$/, '').trim();
    const rhs = colonMatch[3].trim();
    if (lhs.length >= 3 && rhs.length > 0) {
      return { heading: lhs, inlineBody: rhs };
    }
  }
  return {
    heading: cleaned.replace(/[:：]\s*$/, '').trim(),
    inlineBody: '',
  };
}

export function parseAiModules(aiBreakdown: string): ParsedAiModule[] {
  const trimmed = aiBreakdown.trim();
  if (!trimmed) return [];

  // Support Sprint 2 structured JSON output (stripping optional markdown fences) while staying 100% backwards-compatible
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*\n?/i, '')
    .replace(/\n?```\s*$/i, '')
    .trim();
  if (unfenced.startsWith('{')) {
    try {
      const obj = JSON.parse(unfenced) as {
        hookArchetype?: string | null;
        visualHookNotes?: string | null;
        modules?: Array<{
          moduleNumber?: number;
          heading?: string;
          timeRange?: string | null;
          body?: string;
        }>;
      };
      if (obj && Array.isArray(obj.modules)) {
        const parsedModules: ParsedAiModule[] = [];
        for (let i = 0; i < obj.modules.length; i++) {
          const item = obj.modules[i];
          if (!item || typeof item !== 'object') continue;
          const num =
            typeof item.moduleNumber === 'number' &&
            item.moduleNumber >= 1 &&
            item.moduleNumber <= 5
              ? item.moduleNumber
              : i + 1;
          if (num < 1 || num > 5) continue;
          const heading = String(item.heading ?? '').trim() || `模块 ${num}`;
          let body = String(item.body ?? '').trim();
          if (num === 1) {
            const extraParts: string[] = [];
            if (obj.hookArchetype?.trim()) {
              extraParts.push(`钩子原型：${obj.hookArchetype.trim()}`);
            }
            if (obj.visualHookNotes?.trim() && !body.includes(obj.visualHookNotes.trim())) {
              extraParts.push(`画面开场：${obj.visualHookNotes.trim()}`);
            }
            if (extraParts.length > 0) {
              body = body ? `${extraParts.join(' · ')}\n${body}` : extraParts.join(' · ');
            }
          }
          if (!heading && !body) continue;
          const isChecklist = num === 5 || /借鉴清单|可迁移|行动清单/.test(heading);
          const rangeSrc = `${item.timeRange ?? ''} ${heading} ${body.split(/\r?\n/, 1)[0] ?? ''}`;
          const anchor = isChecklist
            ? { startSeconds: null, endSeconds: null }
            : extractTimeRangeAnchor(rangeSrc);
          parsedModules.push({
            moduleNumber: num,
            indexLabel: `0${num}`,
            heading,
            body,
            startSeconds: anchor.startSeconds,
            endSeconds: anchor.endSeconds,
            isTimelineBand: !isChecklist,
          });
        }
        if (parsedModules.length >= 2) {
          return parsedModules.sort((a, b) => a.moduleNumber - b.moduleNumber);
        }
      }
    } catch {
      // Fall through cleanly to legacy numbered markdown parser
    }
  }

  const lines = trimmed.split(/\r?\n/);
  const headingLineRe = /^\s{0,1}(?:#{1,3}\s*)?(?:\*\*)?([1-5])[.、．]\s*(.+)$/;
  const sections: Array<{
    moduleNumber: number;
    rawHeadingLine: string;
    bodyLines: string[];
  }> = [];

  for (const line of lines) {
    const m = headingLineRe.exec(line);
    if (m) {
      const num = Number(m[1]);
      const expectedNext = sections.length === 0 ? num : sections[sections.length - 1].moduleNumber + 1;
      const isMonotonicNext =
        sections.length === 0
          ? num === 1
          : num === expectedNext && sections[sections.length - 1].moduleNumber < 5;
      if (isMonotonicNext) {
        sections.push({
          moduleNumber: num,
          rawHeadingLine: `${num}. ${m[2].trim()}`,
          bodyLines: [],
        });
        continue;
      }
    }
    if (sections.length > 0) {
      sections[sections.length - 1].bodyLines.push(line);
    }
  }

  if (sections.length < 2) return [];

  return sections.map((sec) => {
    const { heading, inlineBody } = splitInlineHeadingAndBody(sec.rawHeadingLine);
    const trailingBody = sec.bodyLines.join('\n').trim();
    const rawBody = inlineBody
      ? trailingBody
        ? `${inlineBody}\n${trailingBody}`
        : inlineBody
      : trailingBody;
    const isChecklist =
      sec.moduleNumber === 5 || /借鉴清单|可迁移|行动清单/.test(heading);
    const firstBodyLine = rawBody.split(/\r?\n/, 1)[0] ?? '';
    const anchor = isChecklist
      ? { startSeconds: null, endSeconds: null }
      : extractTimeRangeAnchor(`${heading} ${firstBodyLine}`);

    return {
      moduleNumber: sec.moduleNumber,
      indexLabel: `0${sec.moduleNumber}`,
      heading,
      body: rawBody,
      startSeconds: anchor.startSeconds,
      endSeconds: anchor.endSeconds,
      isTimelineBand: !isChecklist,
    };
  });
}

export interface BenchmarkStudyWorkspaceProps {
  video: BenchmarkVideoDto;
  activeTab: StudyTab;
  onTabChange: (tab: StudyTab) => void;
  notesDraft: string;
  onNotesChange: (next: string) => void;
  onBlurFlush: () => void;
  saveStatus: StudySaveStatus;
  saveError: string | null;
  notesTextareaRef: RefObject<HTMLTextAreaElement | null>;
  onSeekToSeconds: (seconds: number) => void;
  aiConfigured: boolean;
  transcribeProgress: TranscribeProgressEvent | null;
  currentTime?: number;
  mediaDuration?: number | null;
  isPlaying?: boolean;
  onCreateScheduleFromSnippet?: (
    hookText: string,
    clockLabel: string | null,
    clipRange?: [number, number] | null,
  ) => void;
}

function parseClockSeconds(label: string | null): number | null {
  if (!label) return null;
  const m = /^(\d{1,3}):(\d{2})$/.exec(label.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

interface SelectionToolbarState {
  text: string;
  clockLabel: string | null;
  lineIdx: number | null;
  left: number;
  top: number;
}

const TRANSCRIPT_PAUSE_MS = 6000;

export function BenchmarkStudyWorkspace({
  video,
  activeTab,
  onTabChange,
  notesDraft,
  onNotesChange,
  onBlurFlush,
  saveStatus,
  saveError,
  notesTextareaRef,
  onSeekToSeconds,
  aiConfigured,
  transcribeProgress,
  currentTime = 0,
  mediaDuration = null,
  isPlaying: _isPlaying = false,
  onCreateScheduleFromSnippet,
}: BenchmarkStudyWorkspaceProps) {
  const { showToast } = useToast();
  const [transcribingById, setTranscribingById] = useState<Record<string, boolean>>({});
  const [analyzingById, setAnalyzingById] = useState<Record<string, boolean>>({});
  const [aiError, setAiError] = useState<string | null>(null);
  const [needsAiKeyError, setNeedsAiKeyError] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [autoFollow, setAutoFollow] = useState(true);
  const [followPausedByUser, setFollowPausedByUser] = useState(false);
  const [selectionToolbar, setSelectionToolbar] = useState<SelectionToolbarState | null>(null);
  const [inlineQuotedNotice, setInlineQuotedNotice] = useState<string | null>(null);
  const [notesTabPulse, setNotesTabPulse] = useState(false);
  const [recentQuotedIdx, setRecentQuotedIdx] = useState<number | null>(null);

  const copyTimerRef = useRef<number | null>(null);
  const quoteNoticeTimerRef = useRef<number | null>(null);
  const notesPulseTimerRef = useRef<number | null>(null);
  const quotedRowTimerRef = useRef<number | null>(null);
  const userScrollPauseUntilRef = useRef<number>(0);
  const pauseResetTimerRef = useRef<number | null>(null);
  const transcriptListRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledLineIdxRef = useRef<number>(-1);
  const activeVideoIdRef = useRef(video.id);
  activeVideoIdRef.current = video.id;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      if (quoteNoticeTimerRef.current !== null) {
        window.clearTimeout(quoteNoticeTimerRef.current);
        quoteNoticeTimerRef.current = null;
      }
      if (notesPulseTimerRef.current !== null) {
        window.clearTimeout(notesPulseTimerRef.current);
        notesPulseTimerRef.current = null;
      }
      if (quotedRowTimerRef.current !== null) {
        window.clearTimeout(quotedRowTimerRef.current);
        quotedRowTimerRef.current = null;
      }
      if (pauseResetTimerRef.current !== null) {
        window.clearTimeout(pauseResetTimerRef.current);
        pauseResetTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setAiError(null);
    setNeedsAiKeyError(false);
    setCopiedKey(null);
    setSelectionToolbar(null);
    setFollowPausedByUser(false);
    setNotesTabPulse(false);
    setRecentQuotedIdx(null);
    userScrollPauseUntilRef.current = 0;
    lastScrolledLineIdxRef.current = -1;
  }, [video.id]);

  useEffect(() => {
    if (activeTab !== 'transcript') {
      setSelectionToolbar(null);
    } else {
      lastScrolledLineIdxRef.current = -1;
    }
  }, [activeTab]);

  const transcribing = Boolean(transcribingById[video.id]);
  const analyzing = Boolean(analyzingById[video.id]);

  const effectiveMediaDuration =
    typeof mediaDuration === 'number' && Number.isFinite(mediaDuration) && mediaDuration > 0
      ? mediaDuration
      : video.durationSeconds;

  const timestamps = useMemo(() => extractBenchmarkTimestamps(notesDraft), [notesDraft]);
  const transcriptLines = useMemo(
    () => parseTranscriptLines(video.transcript, effectiveMediaDuration),
    [video.transcript, effectiveMediaDuration],
  );
  const hasEstimatedTranscript = useMemo(
    () => transcriptLines.some((l) => l.estimated),
    [transcriptLines],
  );
  const aiModules = useMemo(
    () => parseAiModules(video.aiBreakdown),
    [video.aiBreakdown],
  );

  const activeLineIndex = useMemo(() => {
    if (transcriptLines.length === 0) return -1;
    let matched = -1;
    for (let i = 0; i < transcriptLines.length; i++) {
      const line = transcriptLines[i];
      if (line.seconds === null) continue;
      if (currentTime >= line.seconds) {
        matched = i;
      } else {
        break;
      }
    }
    return matched;
  }, [transcriptLines, currentTime]);

  const scrollLineIntoCenter = useCallback((lineIdx: number) => {
    const container = transcriptListRef.current;
    if (!container || lineIdx < 0) return;
    const row = container.querySelector<HTMLElement>(`[data-transcript-idx="${lineIdx}"]`);
    if (!row) return;
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const scrollParent = container.closest<HTMLElement>('.wb-benchmark-study-scroll');
    if (
      scrollParent &&
      typeof scrollParent.scrollTo === 'function' &&
      scrollParent.scrollHeight > scrollParent.clientHeight
    ) {
      const parentRect = scrollParent.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const targetTop =
        scrollParent.scrollTop +
        (rowRect.top - parentRect.top) -
        Math.max(0, (parentRect.height - rowRect.height) / 2);
      scrollParent.scrollTo({
        top: Math.max(0, targetTop),
        behavior: reducedMotion ? 'auto' : 'smooth',
      });
      return;
    }
    if (typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({
        block: 'center',
        behavior: reducedMotion ? 'auto' : 'smooth',
      });
    }
  }, []);

  // Polite auto-follow scrolling on playback progression or manual scrubbing
  useEffect(() => {
    if (
      activeTab !== 'transcript' ||
      !autoFollow ||
      activeLineIndex < 0 ||
      activeLineIndex === lastScrolledLineIdxRef.current
    ) {
      return;
    }
    if (Date.now() < userScrollPauseUntilRef.current) {
      return;
    }
    lastScrolledLineIdxRef.current = activeLineIndex;
    scrollLineIntoCenter(activeLineIndex);
  }, [activeTab, autoFollow, activeLineIndex, scrollLineIntoCenter]);

  const handleUserScrollTranscript = useCallback(() => {
    if (!autoFollow) return;
    userScrollPauseUntilRef.current = Date.now() + TRANSCRIPT_PAUSE_MS;
    setFollowPausedByUser(true);
    if (pauseResetTimerRef.current !== null) {
      window.clearTimeout(pauseResetTimerRef.current);
    }
    pauseResetTimerRef.current = window.setTimeout(() => {
      pauseResetTimerRef.current = null;
      if (Date.now() >= userScrollPauseUntilRef.current) {
        setFollowPausedByUser(false);
      }
    }, TRANSCRIPT_PAUSE_MS + 50);
  }, [autoFollow]);

  const handleJumpToActiveLine = useCallback(() => {
    userScrollPauseUntilRef.current = 0;
    setFollowPausedByUser(false);
    if (pauseResetTimerRef.current !== null) {
      window.clearTimeout(pauseResetTimerRef.current);
      pauseResetTimerRef.current = null;
    }
    if (activeLineIndex >= 0) {
      lastScrolledLineIdxRef.current = activeLineIndex;
      scrollLineIntoCenter(activeLineIndex);
    }
  }, [activeLineIndex, scrollLineIntoCenter]);

  // Esc dismissal priority & outside click dismissal for selection toolbar
  useEffect(() => {
    if (!selectionToolbar) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setSelectionToolbar(null);
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (
        toolbarRef.current &&
        e.target instanceof Node &&
        toolbarRef.current.contains(e.target)
      ) {
        return;
      }
      setSelectionToolbar(null);
    };
    const onScroll = () => setSelectionToolbar(null);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [selectionToolbar]);

  const handleTranscriptSelection = useCallback(() => {
    const container = transcriptListRef.current;
    if (!container || typeof window === 'undefined') return;
    const sel = window.getSelection?.();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionToolbar(null);
      return;
    }
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (text.length < 2 || text.length > 120) {
      setSelectionToolbar(null);
      return;
    }
    const anchorEl =
      sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement;
    const focusEl =
      sel.focusNode instanceof Element ? sel.focusNode : sel.focusNode?.parentElement;
    if (!anchorEl || !focusEl || !container.contains(anchorEl) || !container.contains(focusEl)) {
      setSelectionToolbar(null);
      return;
    }
    const lineEl = anchorEl.closest<HTMLElement>('.wb-transcript-line');
    if (!lineEl) {
      setSelectionToolbar(null);
      return;
    }
    const clockLabel = lineEl.getAttribute('data-clock') || null;
    const rawIdx = lineEl.getAttribute('data-transcript-idx');
    const parsedIdx = rawIdx !== null ? Number(rawIdx) : Number.NaN;
    const lineIdx = Number.isInteger(parsedIdx) && parsedIdx >= 0 ? parsedIdx : null;
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 820;
    const toolbarEstW = 286;
    const rawLeft = rect.left + rect.width / 2 - toolbarEstW / 2;
    const clampedLeft = Math.max(12, Math.min(vw - toolbarEstW - 12, rawLeft));
    const clampedTop =
      rect.top > 54
        ? Math.max(10, rect.top - 42)
        : Math.min(vh - 46, (rect.bottom || 80) + 8);
    setSelectionToolbar({
      text,
      clockLabel,
      lineIdx,
      left: clampedLeft,
      top: clampedTop,
    });
  }, []);

  const appendQuoteWithFeedback = useCallback(
    (snippetText: string, clockLabel: string | null, lineIdx: number | null) => {
      const clean = snippetText.trim();
      if (!clean) return;
      const effectiveClock = clockLabel?.trim() || formatClock(currentTime);
      const prefix = notesDraft.trim() ? `${notesDraft.replace(/\s+$/, '')}\n` : '';
      const quote = `[${effectiveClock}] 「${clean}」`;
      onNotesChange(`${prefix}${quote}`);

      if (quoteNoticeTimerRef.current !== null) {
        window.clearTimeout(quoteNoticeTimerRef.current);
      }
      setInlineQuotedNotice('已记入笔记 ✓');
      quoteNoticeTimerRef.current = window.setTimeout(() => {
        quoteNoticeTimerRef.current = null;
        setInlineQuotedNotice(null);
      }, 2400);

      if (notesPulseTimerRef.current !== null) {
        window.clearTimeout(notesPulseTimerRef.current);
      }
      setNotesTabPulse(true);
      notesPulseTimerRef.current = window.setTimeout(() => {
        notesPulseTimerRef.current = null;
        setNotesTabPulse(false);
      }, 1800);

      if (lineIdx !== null) {
        if (quotedRowTimerRef.current !== null) {
          window.clearTimeout(quotedRowTimerRef.current);
        }
        setRecentQuotedIdx(lineIdx);
        quotedRowTimerRef.current = window.setTimeout(() => {
          quotedRowTimerRef.current = null;
          setRecentQuotedIdx(null);
        }, 1800);
      }

      const preview = clean.length > 18 ? `${clean.slice(0, 18)}…` : clean;
      showToast({
        kind: 'success',
        message: `已记入拆解笔记 [${effectiveClock}]「${preview}」`,
        actionLabel: '查看笔记',
        onAction: () => {
          onTabChange('notes');
          requestAnimationFrame(() => notesTextareaRef.current?.focus());
        },
      });
    },
    [currentTime, notesDraft, onNotesChange, onTabChange, notesTextareaRef, showToast],
  );

  const handleSelectionQuoteInPlace = useCallback(() => {
    if (!selectionToolbar) return;
    const { text, clockLabel, lineIdx } = selectionToolbar;
    setSelectionToolbar(null);
    window.getSelection?.()?.removeAllRanges?.();
    appendQuoteWithFeedback(text, clockLabel, lineIdx);
  }, [selectionToolbar, appendQuoteWithFeedback]);

  const handleSelectionCopyQuote = useCallback(async () => {
    if (!selectionToolbar) return;
    const formatted = selectionToolbar.clockLabel
      ? `[${selectionToolbar.clockLabel}] 「${selectionToolbar.text}」—— ${video.title}`
      : `「${selectionToolbar.text}」—— ${video.title}`;
    try {
      await navigator.clipboard?.writeText(formatted);
      showToast({ kind: 'success', message: '已复制金句到剪贴板 ✓' });
    } catch {
      // ignore
    } finally {
      setSelectionToolbar(null);
      window.getSelection?.()?.removeAllRanges?.();
    }
  }, [selectionToolbar, video.title, showToast]);

  const handleSelectionToSchedule = useCallback(() => {
    if (!selectionToolbar) return;
    const { text, clockLabel, lineIdx } = selectionToolbar;
    let clipRange: [number, number] | null = null;
    const startSec =
      lineIdx !== null && transcriptLines[lineIdx]?.seconds !== null
        ? transcriptLines[lineIdx].seconds!
        : parseClockSeconds(clockLabel);
    if (startSec !== null && Number.isFinite(startSec)) {
      const cleanStart = Math.max(0, Math.round(startSec));
      const nextSec =
        lineIdx !== null
          ? transcriptLines
              .slice(lineIdx + 1)
              .find((l) => l.seconds !== null && l.seconds > cleanStart)?.seconds ?? null
          : null;
      const cap =
        effectiveMediaDuration && effectiveMediaDuration > cleanStart
          ? effectiveMediaDuration
          : cleanStart + 15;
      const endSec = Math.max(
        cleanStart + 1,
        Math.round(Math.min(cap, nextSec ?? cleanStart + 15)),
      );
      clipRange = [cleanStart, endSec];
    }
    setSelectionToolbar(null);
    window.getSelection?.()?.removeAllRanges?.();
    onCreateScheduleFromSnippet?.(text, clockLabel, clipRange);
  }, [
    selectionToolbar,
    transcriptLines,
    effectiveMediaDuration,
    onCreateScheduleFromSnippet,
  ]);

  const hasLocalVideo =
    video.downloadState === 'ready' &&
    Boolean(video.localVideoFilename || video.playbackUrl);
  const hasTranscript = Boolean(video.transcript.trim());
  const hasAiBreakdown = Boolean(video.aiBreakdown.trim());
  const canAnalyzeAi = Boolean(
    video.transcript.trim() || video.summaryText.trim() || video.title.trim(),
  );

  const handleAppendStarter = (starter: string) => {
    const prefix = notesDraft.trim() ? `${notesDraft.replace(/\s+$/, '')}\n` : '';
    onNotesChange(`${prefix}· ${starter}：`);
    requestAnimationFrame(() => notesTextareaRef.current?.focus());
  };

  const handleCopyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      setCopiedKey(key);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedKey(null);
      }, 1400);
    } catch {
      // ignore
    }
  };

  const handleAppendSectionToNotes = (heading: string, content: string) => {
    const clean = content.trim();
    if (!clean) return;
    const prefix = notesDraft.trim() ? `${notesDraft.replace(/\s+$/, '')}\n\n` : '';
    onNotesChange(`${prefix}${heading}\n${clean}`);
    onTabChange('notes');
    requestAnimationFrame(() => notesTextareaRef.current?.focus());
  };

  const handleQuoteTranscriptLine = (line: ParsedTranscriptLine, idx: number) => {
    appendQuoteWithFeedback(line.body, line.clockLabel, idx);
  };

  const handleTranscribe = async () => {
    const targetId = video.id;
    setTranscribingById((prev) => ({ ...prev, [targetId]: true }));
    setAiError(null);
    setNeedsAiKeyError(false);
    try {
      await transcribeBenchmarkVideo(targetId);
    } catch (err) {
      if (activeVideoIdRef.current === targetId) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg !== '已取消') {
          if (msg.includes('密钥') || msg.includes('API Key') || msg.includes('NotConfigured')) {
            setNeedsAiKeyError(true);
          }
          setAiError(msg);
        }
      }
    } finally {
      setTranscribingById((prev) => {
        if (!prev[targetId]) return prev;
        const next = { ...prev };
        delete next[targetId];
        return next;
      });
    }
  };

  const handleCancelTranscribe = async () => {
    const targetId = video.id;
    try {
      await cancelBenchmarkTranscribe(targetId);
    } catch {
      // ignore
    } finally {
      setTranscribingById((prev) => {
        if (!prev[targetId]) return prev;
        const next = { ...prev };
        delete next[targetId];
        return next;
      });
    }
  };

  const handleAnalyzeStructure = async () => {
    const targetId = video.id;
    setAnalyzingById((prev) => ({ ...prev, [targetId]: true }));
    setAiError(null);
    setNeedsAiKeyError(false);
    try {
      await analyzeBenchmarkStructure(targetId);
    } catch (err) {
      if (activeVideoIdRef.current === targetId) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('密钥') || msg.includes('API Key') || msg.includes('NotConfigured')) {
          setNeedsAiKeyError(true);
        }
        setAiError(msg);
      }
    } finally {
      setAnalyzingById((prev) => {
        if (!prev[targetId]) return prev;
        const next = { ...prev };
        delete next[targetId];
        return next;
      });
    }
  };

  const saveLabel =
    saveStatus === 'typing'
      ? '正在输入…'
      : saveStatus === 'saving'
        ? '保存中…'
        : saveStatus === 'saved'
          ? '已保存 ✓'
          : saveStatus === 'error'
            ? '没有保存成功，内容还在这里'
            : '';

  return (
    <SketchCard variant="raised" data-testid="benchmark-study-workspace">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="wb-toolbar-row">
          <div className="sketch-segmented-group" role="tablist" aria-label="拉片学习区">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'notes'}
              data-just-added={notesTabPulse ? 'true' : 'false'}
              className="sketch-segmented-btn"
              onClick={() => onTabChange('notes')}
              data-testid="study-tab-notes"
            >
              拆解笔记{timestamps.length > 0 ? ` (${timestamps.length})` : ''}
              {notesTabPulse ? ' +1' : ''}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'transcript'}
              className="sketch-segmented-btn"
              onClick={() => onTabChange('transcript')}
              data-testid="study-tab-transcript"
            >
              口播逐字稿{hasTranscript ? ' ✓' : ''}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'ai'}
              className="sketch-segmented-btn"
              onClick={() => onTabChange('ai')}
              data-testid="study-tab-ai"
            >
              AI 结构拆解{hasAiBreakdown ? ' ✓' : ''}
            </button>
          </div>

          {activeTab === 'notes' && saveLabel ? (
            <span
              data-testid="benchmark-notes-save-status"
              style={{
                fontSize: 'var(--text-caption)',
                fontWeight: 600,
                color:
                  saveStatus === 'error'
                    ? 'var(--sketch-negative-red)'
                    : saveStatus === 'saved'
                      ? 'var(--sketch-positive-green)'
                      : 'var(--sketch-ink-muted)',
              }}
            >
              {saveLabel}
            </span>
          ) : null}
        </div>

        {activeTab === 'notes' ? (
          <div
            style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            data-testid="study-panel-notes"
          >
            {timestamps.length > 0 ? (
              <div className="sketch-chip-row" data-testid="benchmark-timestamp-pills">
                {timestamps.map((ts) => (
                  <button
                    key={ts.token}
                    type="button"
                    className="wb-timestamp-pill tabular-nums"
                    title={ts.fullText ? `${ts.clock} · ${ts.fullText}` : ts.clock}
                    onClick={() => onSeekToSeconds(ts.seconds)}
                    data-testid={`timestamp-pill-${ts.clock}`}
                  >
                    <span className="wb-timestamp-pill-clock">▶ {ts.clock}</span>
                  </button>
                ))}
              </div>
            ) : null}

            <div className="sketch-chip-row">
              {BENCHMARK_NOTE_STARTERS.map((starter) => (
                <button
                  key={starter}
                  type="button"
                  className="sketch-chip"
                  onClick={() => handleAppendStarter(starter)}
                >
                  + {starter}
                </button>
              ))}
            </div>

            {saveStatus === 'error' && saveError ? (
              <div className="sketch-feedback sketch-feedback--error" role="alert">
                没有保存成功，内容还在这里：{saveError}
              </div>
            ) : null}

            <textarea
              ref={notesTextareaRef}
              className="wb-textarea"
              style={{ minHeight: 220 }}
              placeholder={`边看边记（${formatPrimaryShortcut('T')} 插入当前时间码，点击上方或时间轴上的打点可跳播）…`}
              value={notesDraft}
              onChange={(e) => onNotesChange(e.target.value)}
              onBlur={onBlurFlush}
              data-testid="benchmark-notes-textarea"
            />
          </div>
        ) : activeTab === 'transcript' ? (
          <div
            style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            data-testid="study-panel-transcript"
          >
            {!aiConfigured || needsAiKeyError ? (
              <KeySetupPrompt
                kind="ai"
                variant="inline"
                description="配置 AI 密钥后可使用 ffmpeg 切片口播转写。"
                testId="benchmark-asr-key-prompt"
              />
            ) : null}

            <div className="wb-toolbar-row">
              <div className="wb-inline-actions">
                {transcribing ? (
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    onClick={() => void handleCancelTranscribe()}
                    data-testid="benchmark-cancel-transcribe-btn"
                  >
                    取消转写
                  </SketchButton>
                ) : (
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    disabled={!hasLocalVideo}
                    onClick={() => void handleTranscribe()}
                    data-testid="benchmark-transcribe-btn"
                  >
                    {hasTranscript ? '重新提取口播' : '提取口播逐字稿'}
                  </SketchButton>
                )}
                {hasTranscript ? (
                  <>
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      onClick={() => void handleCopyText('transcript', video.transcript)}
                    >
                      {copiedKey === 'transcript' ? '已复制 ✓' : '复制全文'}
                    </SketchButton>
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      onClick={() =>
                        handleAppendSectionToNotes('【口播逐字稿】', video.transcript)
                      }
                      data-testid="benchmark-transcript-to-notes-btn"
                    >
                      全文写入笔记
                    </SketchButton>
                  </>
                ) : null}
              </div>

              <div className="wb-inline-actions" style={{ gap: 6 }}>
                {inlineQuotedNotice ? (
                  <span
                    style={{
                      fontSize: 'var(--text-caption)',
                      fontWeight: 600,
                      color: 'var(--sketch-positive-green)',
                    }}
                    role="status"
                    data-testid="transcript-inline-quoted-notice"
                  >
                    {inlineQuotedNotice}
                  </span>
                ) : null}
                {hasTranscript ? (
                  <>
                    {followPausedByUser && activeLineIndex >= 0 ? (
                      <SketchButton
                        variant="inline"
                        size="sm"
                        onClick={handleJumpToActiveLine}
                        data-testid="transcript-jump-active-btn"
                      >
                        回到当前播放处
                      </SketchButton>
                    ) : null}
                    <button
                      type="button"
                      className="sketch-chip"
                      aria-pressed={autoFollow}
                      onClick={() => {
                        setAutoFollow((v) => !v);
                        setFollowPausedByUser(false);
                        userScrollPauseUntilRef.current = 0;
                      }}
                      data-testid="transcript-auto-follow-toggle"
                    >
                      {autoFollow ? '跟随播放 ✓' : '跟随播放'}
                    </button>
                  </>
                ) : null}
                {!hasLocalVideo ? (
                  <span style={{ fontSize: 'var(--text-caption)', color: 'var(--sketch-ink-muted)' }}>
                    请先下载或导入本地视频
                  </span>
                ) : transcribing && transcribeProgress ? (
                  <span
                    className="tabular-nums"
                    style={{ fontSize: 'var(--text-caption)', color: 'var(--sketch-ink-muted)' }}
                    data-testid="benchmark-transcribe-progress"
                  >
                    正在识别第 {transcribeProgress.done} 段（共 {transcribeProgress.total} 段）…
                  </span>
                ) : null}
              </div>
            </div>

            {aiError ? (
              <div className="sketch-feedback sketch-feedback--error" role="alert">
                {aiError}
              </div>
            ) : null}

            {hasTranscript ? (
              <>
                {hasEstimatedTranscript ? (
                  <p
                    style={{
                      margin: 0,
                      fontSize: 'var(--text-caption)',
                      color: 'var(--sketch-ink-muted)',
                    }}
                    data-testid="transcript-estimated-hint"
                  >
                    已按视频时长自动分段估算时间点，点击时间标签可跳播；点击「重新提取口播」可升级为精准切片时间码。
                  </p>
                ) : null}
                <div
                  ref={transcriptListRef}
                  className="wb-transcript-list"
                  onWheel={handleUserScrollTranscript}
                  onPointerDown={handleUserScrollTranscript}
                  onTouchStart={handleUserScrollTranscript}
                  onMouseUp={handleTranscriptSelection}
                  onKeyUp={handleTranscriptSelection}
                  data-testid="benchmark-transcript-text"
                >
                  {transcriptLines.map((line, idx) => {
                    const isActiveLine = idx === activeLineIndex;
                    const isJustQuoted = idx === recentQuotedIdx;
                    return (
                      <div
                        key={`${idx}-${line.raw.slice(0, 12)}`}
                        className="wb-transcript-line"
                        data-transcript-idx={idx}
                        data-clock={line.clockLabel ?? ''}
                        data-active={isActiveLine ? 'true' : 'false'}
                        data-just-quoted={isJustQuoted ? 'true' : 'false'}
                      >
                        {line.seconds !== null && line.clockLabel ? (
                          <button
                            type="button"
                            className="wb-timestamp-pill tabular-nums"
                            data-estimated={line.estimated ? 'true' : 'false'}
                            title={
                              line.estimated
                                ? `按时长估算约 ${line.clockLabel} · 点击跳播`
                                : `跳播到 ${line.clockLabel}`
                            }
                            style={{ flexShrink: 0 }}
                            onClick={() => onSeekToSeconds(line.seconds!)}
                          >
                            ▶ {line.estimated ? `~${line.clockLabel}` : line.clockLabel}
                          </button>
                        ) : null}
                        <span className="wb-transcript-line-body">{line.body}</span>
                        <button
                          type="button"
                          className="wb-transcript-quote-btn"
                          style={
                            isJustQuoted
                              ? { opacity: 1, color: 'var(--sketch-positive-green)' }
                              : undefined
                          }
                          title="引用此句到拆解笔记"
                          onClick={() => handleQuoteTranscriptLine(line, idx)}
                        >
                          {isJustQuoted ? '已记入 ✓' : '+ 记入笔记'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              <p
                style={{
                  margin: 0,
                  fontSize: 'var(--text-secondary)',
                  color: 'var(--sketch-ink-muted)',
                }}
              >
                通过本地 ffmpeg 切片提取 16kHz 单声道音频并生成可点播跳帧的口播逐字稿。
              </p>
            )}
          </div>
        ) : (
          <div
            style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            data-testid="study-panel-ai"
          >
            {!aiConfigured || needsAiKeyError ? (
              <KeySetupPrompt
                kind="ai"
                variant="inline"
                description="配置 DeepSeek / OpenAI-Compatible 密钥后可生成 5 模块结构拆解。"
                testId="benchmark-ai-key-prompt"
              />
            ) : null}

            <div className="wb-toolbar-row">
              <div className="wb-inline-actions">
                <SketchButton
                  variant="quiet"
                  size="sm"
                  disabled={analyzing || !canAnalyzeAi}
                  onClick={() => void handleAnalyzeStructure()}
                  data-testid="benchmark-ai-analyze-btn"
                >
                  {analyzing
                    ? '拆解中…'
                    : hasAiBreakdown
                      ? '重新生成拆解'
                      : 'AI 拆解结构'}
                </SketchButton>
                {hasAiBreakdown ? (
                  <>
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      onClick={() => void handleCopyText('ai', video.aiBreakdown)}
                    >
                      {copiedKey === 'ai' ? '已复制 ✓' : '复制全文'}
                    </SketchButton>
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      onClick={() =>
                        handleAppendSectionToNotes('【AI 结构拆解】', video.aiBreakdown)
                      }
                      data-testid="benchmark-ai-to-notes-btn"
                    >
                      全部写入笔记
                    </SketchButton>
                  </>
                ) : null}
              </div>

              <span style={{ fontSize: 'var(--text-caption)', color: 'var(--sketch-ink-muted)' }}>
                {hasTranscript
                  ? '将结合口播逐字稿与作品信息拆解'
                  : '未转写口播，将基于标题与简介拆解'}
              </span>
            </div>

            {aiError ? (
              <div className="sketch-feedback sketch-feedback--error" role="alert">
                {aiError}
              </div>
            ) : null}

            {hasAiBreakdown ? (
              aiModules.length >= 2 ? (
                <div className="wb-ai-module-stack" data-testid="benchmark-ai-breakdown-text">
                  {aiModules.map((mod) => (
                    <div key={mod.heading} className="wb-ai-module-card">
                      <div className="wb-ai-module-head">
                        <strong className="wb-ai-module-title">{mod.heading}</strong>
                        <SketchButton
                          variant="quiet"
                          size="sm"
                          onClick={() =>
                            handleAppendSectionToNotes(`【${mod.heading}】`, mod.body)
                          }
                        >
                          + 采纳此模块
                        </SketchButton>
                      </div>
                      <div className="wb-ai-module-body">{mod.body}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <pre
                  style={{
                    margin: 0,
                    padding: 12,
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--sketch-ink-faint)',
                    backgroundColor: 'var(--sketch-subtle-paper)',
                    whiteSpace: 'pre-wrap',
                    fontSize: 'var(--text-secondary)',
                    lineHeight: 1.6,
                  }}
                  data-testid="benchmark-ai-breakdown-text"
                >
                  {video.aiBreakdown}
                </pre>
              )
            ) : (
              <SketchCard variant="subtle">
                <div
                  style={{
                    fontSize: 'var(--text-secondary)',
                    color: 'var(--sketch-ink-muted)',
                    lineHeight: 1.6,
                  }}
                >
                  <strong style={{ color: 'var(--sketch-ink)' }}>5 模块结构拆解涵盖：</strong>
                  <div>1. 前 3 秒钩子与留人机制</div>
                  <div>2. 内容结构与节奏脉络</div>
                  <div>3. 情绪转折与表达亮点</div>
                  <div>4. 互动引导与转化设计</div>
                  <div>5. 可迁移借鉴清单 3 条</div>
                </div>
              </SketchCard>
            )}
          </div>
        )}
      </div>

      {selectionToolbar
        ? (() => {
            const toolbarEl = (
              <div
                ref={toolbarRef}
                className="wb-selection-toolbar"
                role="toolbar"
                aria-label="逐字稿划词操作"
                style={{
                  left: `${selectionToolbar.left}px`,
                  top: `${selectionToolbar.top}px`,
                }}
                data-testid="transcript-selection-toolbar"
                onMouseDown={(e) => e.preventDefault()}
              >
                <button
                  type="button"
                  className="wb-selection-toolbar-btn"
                  onClick={handleSelectionQuoteInPlace}
                  data-testid="selection-quote-to-notes-btn"
                >
                  + 记入笔记
                </button>
                {onCreateScheduleFromSnippet ? (
                  <button
                    type="button"
                    className="wb-selection-toolbar-btn"
                    onClick={handleSelectionToSchedule}
                    data-testid="selection-to-schedule-btn"
                  >
                    转为排期钩子 →
                  </button>
                ) : null}
                <button
                  type="button"
                  className="wb-selection-toolbar-btn"
                  onClick={() => void handleSelectionCopyQuote()}
                  data-testid="selection-copy-quote-btn"
                >
                  复制金句
                </button>
              </div>
            );
            return typeof document !== 'undefined'
              ? createPortal(toolbarEl, document.body)
              : toolbarEl;
          })()
        : null}
    </SketchCard>
  );
}
