import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const core = fileURLToPath(new URL('./vendor/dash-sites/core/src/', import.meta.url));
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@dash-sites\/core$/, replacement: `${core}index.ts` },
      { find: /^@dash-sites\/core\/(.+)$/, replacement: `${core}$1.ts` },
    ],
  },
  test: { include: ['test/**/*.test.ts'], testTimeout: 30_000 },
});
