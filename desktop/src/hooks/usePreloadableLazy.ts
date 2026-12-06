import {
  Suspense,
  createElement,
  lazy,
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
  let pending: Promise<void> | null = null;

  const preload = (): Promise<void> => {
    if (resolved) return Promise.resolve();
    if (!pending) {
      pending = loader().then((comp) => {
        resolved = comp;
      });
    }
    return pending;
  };

  preloaderRegistry.add(preload);

  const LazyComp = lazy(async () => {
    await preload();
    if (!resolved) {
      throw new Error('Lazy component module failed to resolve');
    }
    return { default: resolved };
  });

  const Component = (props: TProps): ReactElement => {
    if (resolved) {
      return createElement(resolved, props);
    }
    return createElement(
      Suspense,
      { fallback: null },
      createElement(LazyComp, props),
    );
  };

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
