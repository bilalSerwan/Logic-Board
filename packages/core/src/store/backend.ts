import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { WORKSPACE_DIR, readTextIfExists, writeFileAtomic } from './fs.js';

/**
 * Where a BoardStore keeps its documents. Paths are relative to the workspace and always use "/":
 * `config.json`, `boards/<id>/board.json`, `boards/<id>/layout.json`, `boards/<id>/changesets/<cs>.json`
 * and `boards/<id>/assets/<file>`. The store holds the logic; a backend only reads and writes.
 *
 * - FileBackend: the `.logicboard/` folder in a repo (local mode, as since Phase 1).
 * - SqliteBackend (server package): one team's documents in the server database (Phase 7).
 */
export interface StoreBackend {
  /** Human-readable location, for messages and the web app's footer. */
  readonly location: string;
  readText(path: string): Promise<string | undefined>;
  readBytes(path: string): Promise<Uint8Array | undefined>;
  /** Replace a document in one step (readers never see half of it). */
  write(path: string, content: string | Uint8Array): Promise<void>;
  /** Direct children of a folder: sub-folder names or file names. */
  list(dir: string, kind: 'dirs' | 'files'): Promise<string[]>;
  /** Whether a folder (or document) exists. */
  exists(path: string): Promise<boolean>;
  /** Absolute file path for a document, when the backend is the file system (editor links, watcher). */
  filePath?(path: string): string;
  /** Create an empty folder (file system only; other backends have no folders). */
  ensureDir?(path: string): Promise<void>;
  /** Backends that keep every saved version (the account server's database): newest first. */
  versions?(path: string, limit?: number): Array<{ id: number; at: string }>;
  /** A document as it was at a version id (the latest save at or before it). */
  version?(path: string, id: number): string | undefined;
}

export class FileBackend implements StoreBackend {
  readonly dir: string;
  constructor(readonly root: string) {
    this.dir = join(root, WORKSPACE_DIR);
  }
  get location(): string {
    return this.root;
  }
  filePath(path: string): string {
    return join(this.dir, ...path.split('/'));
  }
  readText(path: string): Promise<string | undefined> {
    return readTextIfExists(this.filePath(path));
  }
  async readBytes(path: string): Promise<Uint8Array | undefined> {
    try {
      return await readFile(this.filePath(path));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw err;
    }
  }
  write(path: string, content: string | Uint8Array): Promise<void> {
    return writeFileAtomic(this.filePath(path), content);
  }
  async ensureDir(path: string): Promise<void> {
    await mkdir(this.filePath(path), { recursive: true });
  }
  async list(dir: string, kind: 'dirs' | 'files'): Promise<string[]> {
    try {
      const entries = await readdir(this.filePath(dir), { withFileTypes: true });
      return entries.filter((d) => (kind === 'dirs' ? d.isDirectory() : d.isFile())).map((d) => d.name);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }
  exists(path: string): Promise<boolean> {
    return stat(this.filePath(path)).then(
      () => true,
      () => false,
    );
  }
}
