import { defineProject } from 'vitest/config';

const conditions = ['source', 'import', 'module', 'node', 'default'];
export default defineProject({
  resolve: { conditions },
  ssr: { resolve: { conditions, externalConditions: ['source'] } },
  test: { name: 'server' },
});
