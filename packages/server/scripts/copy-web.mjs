// Put the built web app inside the server package, so the one `logicboard` package serves the UI.
import { cp, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const from = join(here, '..', '..', 'web', 'dist');
const to = join(here, '..', 'dist', 'web');
if (!(await stat(join(from, 'index.html')).catch(() => undefined))) {
  console.error('[logicboard] packages/web/dist is missing; build the web package first.');
  process.exit(1);
}
await rm(to, { recursive: true, force: true });
await cp(from, to, { recursive: true });
console.log(`[logicboard] copied web app → ${to}`);
