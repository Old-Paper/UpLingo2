import { expect, type Page } from '@playwright/test';

export interface ConsoleErrorCollector {
  errors: string[];
  assertNoErrors: (viewLabel: string) => void;
  reset: () => void;
}

export function attachConsoleErrorCollector(page: Page): ConsoleErrorCollector {
  const errors: string[] = [];
  page.on('pageerror', (err) => {
    errors.push(`[pageerror] ${err.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(`[console.error] ${msg.text()}`);
    }
  });
  return {
    errors,
    assertNoErrors(viewLabel: string) {
      expect(errors, `${viewLabel} emitted console/page errors`).toEqual([]);
    },
    reset() {
      errors.length = 0;
    },
  };
}

export interface LayoutInvariantOptions {
  /** Skip checking main-canvas primary CTA count when a modal dialog is intentionally open. */
  modalOpen?: boolean;
  /** Maximum allowed visible primary CTAs outside dialogs (default: 1 per INV-01). */
  maxPrimaryCtas?: number;
  /** Optional console/page error collector to assert zero runtime errors. */
  collector?: ConsoleErrorCollector;
}

export async function assertPageLayoutInvariants(
  page: Page,
  viewLabel: string,
  options: LayoutInvariantOptions = {},
): Promise<void> {
  const { modalOpen = false, maxPrimaryCtas = 1, collector } = options;

  // 1. Zero horizontal overflow
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    overflow.scrollWidth,
    `${viewLabel} horizontal overflow (${overflow.scrollWidth} > ${overflow.clientWidth})`,
  ).toBeLessThanOrEqual(overflow.clientWidth);

  // 2. Zero broken visible images
  const brokenImgs = await page.locator('img:visible').evaluateAll((imgs) =>
    imgs
      .filter((img) => {
        const el = img as HTMLImageElement;
        return !el.complete || el.naturalWidth === 0;
      })
      .map((img) => (img as HTMLImageElement).src),
  );
  expect(brokenImgs, `${viewLabel} has broken visible images`).toEqual([]);

  // 3. Zero console / page errors
  if (collector) {
    collector.assertNoErrors(viewLabel);
  }

  // 4. INV-01: <= 1 visible primary CTA outside open dialogs
  if (!modalOpen) {
    const primaryCtas = await page.evaluate(() => {
      const candidates = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.sketch-btn--primaryInk, .sketch-split-refresh',
        ),
      );
      const visible: string[] = [];
      for (const el of candidates) {
        if (el.closest('dialog')) continue;
        const style = window.getComputedStyle(el);
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          Number(style.opacity) === 0
        ) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        visible.push(
          el.getAttribute('data-testid') ||
            el.textContent?.trim().slice(0, 28) ||
            el.className,
        );
      }
      return visible;
    });
    expect(
      primaryCtas.length,
      `${viewLabel} violated INV-01 (visible primary CTAs > ${maxPrimaryCtas}): [${primaryCtas.join(', ')}]`,
    ).toBeLessThanOrEqual(maxPrimaryCtas);
  }
}

/**
 * Locks Benchmark player controls bar to a single row (height <= 42px)
 * with zero horizontal overlap or clipping between sibling buttons.
 */
export async function assertBenchmarkControlsSingleRow(
  page: Page,
  viewLabel: string,
): Promise<void> {
  const controls = page.getByTestId('benchmark-player-controls');
  await controls.waitFor({ state: 'visible' });
  const box = await controls.boundingBox();
  expect(box, `${viewLabel} benchmark-player-controls boundingBox missing`).not.toBeNull();
  expect(
    box!.height,
    `${viewLabel} benchmark-player-controls wrapped (${box!.height}px > 42px)`,
  ).toBeLessThanOrEqual(42);

  const overlapIssues = await controls.evaluate((bar) => {
    const barRect = bar.getBoundingClientRect();
    const btns = Array.from(bar.querySelectorAll<HTMLButtonElement>('button')).filter((b) => {
      if (b.closest('.wb-director-popover')) return false;
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const rects = btns
      .map((b) => ({
        label: b.getAttribute('data-testid') || b.textContent?.trim() || 'btn',
        r: b.getBoundingClientRect(),
      }))
      .sort((a, b) => a.r.left - b.r.left);
    const issues: string[] = [];
    for (let i = 0; i < rects.length; i += 1) {
      const cur = rects[i];
      if (cur.r.right > barRect.right + 1) {
        issues.push(`${cur.label} overflows bar right (${cur.r.right.toFixed(1)} > ${barRect.right.toFixed(1)})`);
      }
      if (i > 0) {
        const prev = rects[i - 1];
        if (prev.r.right > cur.r.left + 1) {
          issues.push(`${prev.label} overlaps ${cur.label} (${prev.r.right.toFixed(1)} > ${cur.r.left.toFixed(1)})`);
        }
      }
    }
    return issues;
  });
  expect(overlapIssues, `${viewLabel} benchmark-player-controls overlap/clipping`).toEqual([]);
}

/**
 * Locks Accounts split-pane top alignment: when pending queue is idle (placed at bottom),
 * AccountDetailHeader top aligns closely with the left BrandAccountTree header (<= 16px delta).
 */
export async function assertAccountsSplitTopAligned(
  page: Page,
  viewLabel: string,
): Promise<void> {
  const leftHead = page.locator('[data-testid="brand-account-tree"] .wb-studio-list-head');
  const rightHeader = page.getByTestId('account-detail-header');
  await leftHead.waitFor({ state: 'visible' });
  await rightHeader.waitFor({ state: 'visible' });

  const leftBox = await leftHead.boundingBox();
  const rightBox = await rightHeader.boundingBox();
  expect(leftBox, `${viewLabel} brand-account-tree header box missing`).not.toBeNull();
  expect(rightBox, `${viewLabel} account-detail-header box missing`).not.toBeNull();

  // Compare top content edge (left head has 12px top padding, detail inner has 18px top padding -> ~6px delta)
  const leftContentTop = leftBox!.y + 12;
  const deltaY = Math.abs(rightBox!.y - leftContentTop);
  expect(
    deltaY,
    `${viewLabel} accounts split-pane top misaligned (delta=${deltaY}px > 16px, leftTop=${leftContentTop}, rightTop=${rightBox!.y})`,
  ).toBeLessThanOrEqual(16);
}
