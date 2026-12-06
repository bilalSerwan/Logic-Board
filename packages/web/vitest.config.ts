import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineProject } from 'vitest/config';

// "@logicboard/source" makes workspace packages resolve to their TypeScript sources (no build needed for tests).
export default defineProject({
  resolve: { conditions: ['@logicboard/source', ...defaultClientConditions] },
  ssr: { resolve: { conditions: ['@logicboard/source', ...defaultServerConditions] } },
  test: { name: 'web', include: ['test/**/*.test.ts'] },
});
