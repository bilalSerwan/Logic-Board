// `pnpm lb …`: run the CLI from TypeScript sources (no build of core/server needed; the web app must be built).
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, '..', 'src', 'cli.ts');
// Absolute, so it works whatever the working directory is (e.g. `logicboard mcp` started by an agent).
const tsx = import.meta.resolve('tsx');
const child = spawn(
  process.execPath,
  ['--conditions=@logicboard/source', '--import', tsx, cli, ...process.argv.slice(2)],
  {
    stdio: 'inherit',
    cwd: process.env.INIT_CWD ?? process.cwd(),
  },
);
child.on('exit', (code) => process.exit(code ?? 0));
