import '@testing-library/jest-dom/vitest';
import { beforeAll } from 'vitest';
import { preloadAllRegisteredLazyComponents } from './hooks/usePreloadableLazy';

beforeAll(async () => {
  await preloadAllRegisteredLazyComponents();
});
