import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    rolldownOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        tray: resolve(import.meta.dirname, 'tray.html'),
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    // Files run in parallel, one jsdom worker each. On a loaded machine a single
    // test can legitimately take several seconds, so the default 5s cap aborts
    // correct-but-slow renders. Keep it generous; a real hang still fails.
    testTimeout: 20_000,
    setupFiles: ['./src/test-setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
  },
});
