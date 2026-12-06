import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface UseVirtualListOptions {
  count: number;
  estimateItemHeight: number;
  getItemHeight?: (index: number) => number;
  overscan?: number;
  enabled?: boolean;
  fallbackViewportHeight?: number;
}

export interface UseVirtualListResult {
  containerRef: React.RefObject<HTMLDivElement | null>;
  enabled: boolean;
  startIndex: number;
  endIndex: number;
  paddingTop: number;
  paddingBottom: number;
  totalHeight: number;
  handleScroll: () => void;
  scrollToIndex: (index: number, block?: 'nearest' | 'center') => void;
}

function findIndexForOffset(offsets: Float64Array, count: number, offset: number): number {
  let lo = 0;
  let hi = Math.max(0, count - 1);
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1] <= offset) {
      lo = mid + 1;
    } else if (offsets[mid] > offset) {
      hi = mid - 1;
    } else {
      return mid;
    }
  }
  return Math.max(0, Math.min(count - 1, lo));
}

interface VirtualRange {
  startIndex: number;
  endIndex: number;
}

function computeRange(
  offsets: Float64Array,
  count: number,
  scrollTop: number,
  effectiveHeight: number,
  overscan: number,
): VirtualRange {
  if (count <= 0) {
    return { startIndex: 0, endIndex: -1 };
  }
  const safeTop = Math.max(0, scrollTop);
  const rawStart = findIndexForOffset(offsets, count, safeTop);
  const rawEnd = findIndexForOffset(offsets, count, safeTop + Math.max(1, effectiveHeight));
  return {
    startIndex: Math.max(0, rawStart - overscan),
    endIndex: Math.min(count - 1, rawEnd + overscan),
  };
}

export function useVirtualList({
  count,
  estimateItemHeight,
  getItemHeight,
  overscan = 8,
  enabled = true,
  fallbackViewportHeight = 640,
}: UseVirtualListOptions): UseVirtualListResult {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewportHeight, setViewportHeight] = useState(fallbackViewportHeight);
  const scrollTopRef = useRef(0);
  const viewportHeightRef = useRef(fallbackViewportHeight);

  const offsets = useMemo(() => {
    const arr = new Float64Array(count + 1);
    if (!enabled || count === 0) return arr;
    let acc = 0;
    for (let i = 0; i < count; i++) {
      arr[i] = acc;
      const h = getItemHeight ? getItemHeight(i) : estimateItemHeight;
      acc += Math.max(1, h);
    }
    arr[count] = acc;
    return arr;
  }, [count, enabled, estimateItemHeight, getItemHeight]);

  const [range, setRange] = useState<VirtualRange>(() =>
    enabled && count > 0
      ? computeRange(offsets, count, 0, fallbackViewportHeight, overscan)
      : { startIndex: 0, endIndex: Math.max(-1, count - 1) },
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!enabled || !el) return;
    const syncSize = () => {
      const measured = el.clientHeight;
      const nextHeight = measured > 0 ? measured : fallbackViewportHeight;
      viewportHeightRef.current = nextHeight;
      setViewportHeight((prev) => (prev === nextHeight ? prev : nextHeight));
    };
    syncSize();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(syncSize);
      observer.observe(el);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', syncSize);
    return () => window.removeEventListener('resize', syncSize);
  }, [enabled, fallbackViewportHeight]);

  useEffect(() => {
    if (!enabled || count <= 0) {
      const next: VirtualRange = { startIndex: 0, endIndex: Math.max(-1, count - 1) };
      setRange((prev) =>
        prev.startIndex === next.startIndex && prev.endIndex === next.endIndex ? prev : next,
      );
      return;
    }
    const el = containerRef.current;
    if (el) {
      scrollTopRef.current = el.scrollTop;
    }
    const effectiveHeight = viewportHeight > 0 ? viewportHeight : fallbackViewportHeight;
    const next = computeRange(offsets, count, scrollTopRef.current, effectiveHeight, overscan);
    setRange((prev) =>
      prev.startIndex === next.startIndex && prev.endIndex === next.endIndex ? prev : next,
    );
  }, [enabled, count, offsets, viewportHeight, fallbackViewportHeight, overscan]);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el || !enabled || count <= 0) return;
    const nextScrollTop = el.scrollTop;
    scrollTopRef.current = nextScrollTop;
    const effectiveHeight =
      (el.clientHeight > 0 ? el.clientHeight : viewportHeightRef.current) || fallbackViewportHeight;
    const next = computeRange(offsets, count, nextScrollTop, effectiveHeight, overscan);
    setRange((prev) =>
      prev.startIndex === next.startIndex && prev.endIndex === next.endIndex ? prev : next,
    );
  }, [enabled, count, offsets, fallbackViewportHeight, overscan]);

  const totalHeight = enabled && count > 0 ? offsets[count] : 0;

  let startIndex = 0;
  let endIndex = Math.max(-1, count - 1);
  let paddingTop = 0;
  let paddingBottom = 0;

  if (enabled && count > 0) {
    const effectiveHeight = viewportHeight > 0 ? viewportHeight : fallbackViewportHeight;
    const hasValidRange = range.endIndex >= range.startIndex && range.startIndex < count;
    const activeRange = hasValidRange
      ? range
      : computeRange(offsets, count, scrollTopRef.current, effectiveHeight, overscan);
    startIndex = Math.max(0, Math.min(count - 1, activeRange.startIndex));
    endIndex = Math.max(startIndex, Math.min(count - 1, activeRange.endIndex));
    paddingTop = offsets[startIndex];
    paddingBottom = Math.max(0, totalHeight - offsets[endIndex + 1]);
  }

  const scrollToIndex = useCallback(
    (index: number, block: 'nearest' | 'center' = 'nearest') => {
      if (!enabled || index < 0 || index >= count) return;
      const el = containerRef.current;
      const top = offsets[index];
      const bottom = offsets[index + 1];
      const viewH =
        (el && el.clientHeight > 0 ? el.clientHeight : viewportHeightRef.current) ||
        fallbackViewportHeight;
      const currentTop = el ? el.scrollTop : scrollTopRef.current;
      let nextTop = currentTop;

      if (block === 'center') {
        nextTop = Math.max(0, top - Math.max(0, (viewH - (bottom - top)) / 2));
      } else {
        if (top < currentTop) {
          nextTop = top;
        } else if (bottom > currentTop + viewH) {
          nextTop = Math.max(0, bottom - viewH);
        }
      }

      if (nextTop !== currentTop) {
        if (el) {
          el.scrollTop = nextTop;
        }
        scrollTopRef.current = nextTop;
        const next = computeRange(offsets, count, nextTop, viewH, overscan);
        setRange((prev) =>
          prev.startIndex === next.startIndex && prev.endIndex === next.endIndex ? prev : next,
        );
      }
    },
    [count, enabled, fallbackViewportHeight, offsets, overscan],
  );

  return {
    containerRef,
    enabled: Boolean(enabled && count > 0),
    startIndex,
    endIndex,
    paddingTop,
    paddingBottom,
    totalHeight,
    handleScroll,
    scrollToIndex,
  };
}
