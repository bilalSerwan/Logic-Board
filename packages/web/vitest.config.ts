import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineProject } from 'vitest/config';

// "source" makes workspace packages resolve to their TypeScript sources (no build needed for tests).
export default defineProject({
  resolve: { conditions: ['source', ...defaultClientConditions] },
  ssr: { resolve: { conditions: ['source', ...defaultServerConditions] } },
  test: { name: 'web', include: ['test/**/*.test.ts'] },
});
