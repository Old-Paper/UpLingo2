import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import { InMemoryDesktopBridge, resetDefaultMockBridge } from '../../../api';
import {
  CachedMediaImage,
  resetCachedMediaCacheForTest,
} from '../CachedMediaImage';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  invoke: vi.fn(),
}));

describe('CachedMediaImage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCachedMediaCacheForTest();
    delete window.__INCHWISE_MOCK_BRIDGE__;
    resetDefaultMockBridge();
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
  });

  it('passes through inchwise-media:// and data: URLs without calling ensure_cached_image', () => {
    const bridge = new InMemoryDesktopBridge();
    const spy = vi.spyOn(bridge, 'invoke');
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(
      <CachedMediaImage
        src="inchwise-media://localhost/covers/works/acc_w1.jpg"
        folder="workCovers"
        cacheKey="acc_w1"
        alt="本地缓存封面"
      />,
    );

    const img = screen.getByAltText('本地缓存封面');
    expect(img).toHaveAttribute('src', 'inchwise-media://localhost/covers/works/acc_w1.jpg');
    expect(spy).not.toHaveBeenCalled();
  });

  it('automatically caches external https:// URLs via ensure_cached_image and renders inchwise-media://', async () => {
    const bridge = new InMemoryDesktopBridge();
    const spy = vi.spyOn(bridge, 'invoke');
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(
      <CachedMediaImage
        src="https://i0.hdslb.com/bfs/archive/test.jpg"
        folder="workCovers"
        cacheKey="acc_w2"
        alt="B站外链封面"
        fallback={<span data-testid="cover-fallback">占位</span>}
      />,
    );

    // Never puts raw https:// into <img>
    expect(screen.queryByAltText('B站外链封面')).not.toBeInTheDocument();
    expect(screen.getByTestId('cover-fallback')).toBeInTheDocument();

    const img = await screen.findByAltText('B站外链封面');
    expect(img.getAttribute('src')).toMatch(/^inchwise-media:\/\/localhost\/workCovers\/acc_w2_/);
    expect(spy).toHaveBeenCalledWith(
      'ensure_cached_image',
      expect.objectContaining({
        folder: 'workCovers',
        url: 'https://i0.hdslb.com/bfs/archive/test.jpg',
      }),
    );
  });

  it('renders fallback and triggers onError when ensure_cached_image fails or <img> errors', async () => {
    const bridge = new InMemoryDesktopBridge();
    vi.spyOn(bridge, 'invoke').mockRejectedValue(new Error('network error'));
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    const onError = vi.fn();
    render(
      <CachedMediaImage
        src="https://example.com/fail.jpg"
        folder="avatars"
        cacheKey="av_1"
        alt="失败头像"
        fallback={<span data-testid="avatar-fallback">兜底</span>}
        onError={onError}
      />,
    );

    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('avatar-fallback')).toBeInTheDocument();
    expect(screen.queryByAltText('失败头像')).not.toBeInTheDocument();

    // Direct local image error fallback
    resetCachedMediaCacheForTest();
    const onDirectError = vi.fn();
    render(
      <CachedMediaImage
        src="inchwise-media://localhost/avatars/missing.jpg"
        folder="avatars"
        cacheKey="av_2"
        alt="损坏头像"
        fallback={<span data-testid="direct-fallback">兜底2</span>}
        onError={onDirectError}
      />,
    );
    fireEvent.error(screen.getByAltText('损坏头像'));
    expect(onDirectError).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('direct-fallback')).toBeInTheDocument();
  });
});
