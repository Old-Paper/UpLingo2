import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, beforeAll } from 'vitest';
import { preloadAllRegisteredLazyComponents } from './hooks/usePreloadableLazy';

// The suite runs one jsdom worker per test file in parallel. Under that CPU
// contention a React commit can take well over the 1000ms default, so async
// queries (waitFor / findBy*) would time out on slow-but-correct renders and
// fail at random assertion sites. Give them a budget that survives a loaded
// machine while still failing fast on a genuine hang.
configure({ asyncUtilTimeout: 5000 });

beforeAll(async () => {
  await preloadAllRegisteredLazyComponents();
});

// @testing-library/react only auto-registers cleanup when it can detect the test
// runner globals at import time. Registering it explicitly guarantees that every
// test starts from an empty document, so a leftover tree can never satisfy (or
// shadow) a query in the next test.
afterEach(() => {
  cleanup();
});
