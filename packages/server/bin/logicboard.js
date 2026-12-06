#!/usr/bin/env node
// Runs the compiled CLI. In this monorepo without a build, use `pnpm lb` instead.
import { main } from '../dist/cli.js';

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
