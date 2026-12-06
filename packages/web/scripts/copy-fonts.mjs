// Copy Excalidraw's fonts into public/ so the canvas works offline (no CDN).
import { cp, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// The package does not export package.json, so locate it through node_modules (pnpm symlinks it here).
const pkgDir = join(here, '..', 'node_modules', '@excalidraw', 'excalidraw');
const from = join(pkgDir, 'dist', 'prod', 'fonts');
const to = join(here, '..', 'public', 'fonts');

if (!(await stat(to).catch(() => undefined))) {
  await cp(from, to, { recursive: true });
  console.log(`[logicboard] copied Excalidraw fonts → ${to}`);
}
