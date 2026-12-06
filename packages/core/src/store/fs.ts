import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const WORKSPACE_DIR = '.logicboard';

export function workspacePaths(root: string) {
  const dir = join(root, WORKSPACE_DIR);
  return { dir, config: join(dir, 'config.json'), boards: join(dir, 'boards') };
}

export function boardPaths(root: string, id: string) {
  const dir = join(workspacePaths(root).boards, id);
  return {
    dir,
    board: join(dir, 'board.json'),
    layout: join(dir, 'layout.json'),
    assets: join(dir, 'assets'),
    changesets: join(dir, 'changesets'),
  };
}

export function hashText(text: string | Uint8Array): string {
  return createHash('sha1').update(text).digest('hex');
}

export async function readTextIfExists(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

/** Write to a temp file next to the target, then rename, so readers never see a partial file. */
export async function writeFileAtomic(file: string, content: string | Uint8Array): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, content);
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, file);
      return;
    } catch (err) {
      // Windows can briefly lock a file that an editor or watcher has open.
      const code = (err as NodeJS.ErrnoException).code;
      if ((code === 'EPERM' || code === 'EBUSY') && attempt < 5) {
        await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
        continue;
      }
      await rm(tmp, { force: true });
      throw err;
    }
  }
}
