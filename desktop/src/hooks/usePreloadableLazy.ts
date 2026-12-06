import {
  Suspense,
  createElement,
  type ComponentType,
  type ReactElement,
} from 'react';

const preloaderRegistry = new Set<() => Promise<void>>();

export function createPreloadableLazy<TProps extends object>(
  loader: () => Promise<ComponentType<TProps>>,
): {
  Component: (props: TProps) => ReactElement;
  preload: () => Promise<void>;
} {
  let resolved: ComponentType<TProps> | null = null;
  let failure: unknown = null;
  let pending: Promise<void> | null = null;

  const preload = (): Promise<void> => {
    if (resolved) return Promise.resolve();
    if (failure) return Promise.reject(failure);
    if (!pending) {
      pending = loader().then(
        (comp) => {
          resolved = comp;
        },
        (err: unknown) => {
          failure = err;
          throw err;
        },
      );
      // Warming is best effort: callers that only preload must not have to catch.
      pending.catch(() => undefined);
    }
    return pending;
  };

  preloaderRegistry.add(preload);

  // The slot below is deliberately split into two components whose element types
  // never change. Rendering `Suspense > LazyComp` while the chunk is in flight and
  // then `resolved` directly would swap the element type at this position, which
  // makes React unmount and remount the whole page: every bit of page state (draft
  // text, selected row, open panels) would be silently wiped on the first parent
  // re-render after the chunk lands. Instead the inner component always renders the
  // same thing and suspends by throwing the shared promise, so the page mounts
  // exactly once, when its module is available.
  const Inner = (props: TProps): ReactElement => {
    if (failure) throw failure;
    if (!resolved) {
      // `preload()` assigns `pending` synchronously, so it is always set here.
      const inflight = pending ?? preload().then(() => undefined);
      throw inflight;
    }
    return createElement(resolved, props);
  };

  const Component = (props: TProps): ReactElement =>
    createElement(Suspense, { fallback: null }, createElement(Inner, props));

  return { Component, preload };
}

export async function preloadAllRegisteredLazyComponents(): Promise<void> {
  // Loop up to 3 passes so nested lazy modals inside lazy pages (e.g. ReviewPage -> ReviewInsightsModal) settle too.
  for (let pass = 0; pass < 3; pass++) {
    const fns = [...preloaderRegistry];
    await Promise.allSettled(fns.map((fn) => fn()));
    if (preloaderRegistry.size === fns.length) {
      break;
    }
  }
}
