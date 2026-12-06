import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { createPreloadableLazy } from '../hooks/usePreloadableLazy';

/**
 * A page whose module arrives late is the normal case in a packaged build: the chunk
 * is a separate file fetched on first navigation, so it can land while the user is
 * already typing. If the slot swaps element type when the module resolves, React
 * unmounts the page and every draft in it is lost without any error being shown.
 */
function LazyPage(): React.ReactElement {
  const [draft, setDraft] = useState('');
  return (
    <div>
      <span data-testid="page">page</span>
      <textarea
        data-testid="draft"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
    </div>
  );
}

describe('createPreloadableLazy', () => {
  it('keeps the page mounted, and its state, when the module resolves after first render', async () => {
    let release: (component: React.ComponentType<object>) => void = () => {};
    const gate = new Promise<React.ComponentType<object>>((resolve) => {
      release = resolve;
    });

    const { Component, preload } = createPreloadableLazy<object>(() => gate);
    const { rerender } = render(<Component />);

    // The chunk is still in flight: the slot renders nothing yet.
    expect(screen.queryByTestId('page')).toBeNull();

    // The chunk lands. The Suspense boundary retries and the page mounts.
    await act(async () => {
      release(LazyPage as unknown as React.ComponentType<object>);
      await preload();
    });
    expect(screen.getByTestId('page')).toBeTruthy();

    const draft = screen.getByTestId('draft') as HTMLTextAreaElement;
    await act(async () => {
      fireEvent.change(draft, { target: { value: '开场 3 秒字幕偏小' } });
    });
    expect((screen.getByTestId('draft') as HTMLTextAreaElement).value).toBe(
      '开场 3 秒字幕偏小',
    );

    // A parent re-render after the chunk landed must not remount the page and drop
    // the draft. This is the render where a slot that swaps to the resolved
    // component directly would silently reset the whole page.
    await act(async () => {
      rerender(<Component />);
    });
    expect((screen.getByTestId('draft') as HTMLTextAreaElement).value).toBe(
      '开场 3 秒字幕偏小',
    );

    await act(async () => {
      rerender(<Component />);
    });
    expect((screen.getByTestId('draft') as HTMLTextAreaElement).value).toBe(
      '开场 3 秒字幕偏小',
    );
  });
});
