import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { StoreBackend } from '@logicboard/core';

// node:sqlite is built into Node 22 (no dependency) but still prints an "experimental" warning.
// Hide only that one warning; every other warning still shows.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const text = typeof warning === 'string' ? warning : warning.message;
  if (/SQLite is an experimental feature/.test(text)) return;
  (emit as (...args: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;
const { DatabaseSync } = await import('node:sqlite');
type Database = InstanceType<typeof DatabaseSync>;

/**
 * The account server's database (Phase 7): one SQLite file with users, teams, invites, sessions,
 * API tokens, and every team's board documents with a version per save. Schema changes are numbered
 * migrations, applied in order on open.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE teams (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE memberships (
    team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (team_id, user_id)
  );
  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    email TEXT COLLATE NOCASE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    used_by TEXT REFERENCES users(id),
    revoked_at TEXT
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE api_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT
  );
  CREATE TABLE documents (
    team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    content BLOB NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (team_id, path)
  );
  CREATE TABLE document_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    content BLOB NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX document_versions_path ON document_versions (team_id, path, id);
  `,
  // 2: one-time password reset links (no email: an owner or the admin shares the link).
  `
  CREATE TABLE password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
  );
  `,
];

export class AccountDb {
  readonly db: Database;

  constructor(readonly file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private migrate(): void {
    const version = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    for (let v = version; v < MIGRATIONS.length; v++) {
      this.transaction(() => {
        this.db.exec(MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }

  get schemaVersion(): number {
    return (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  get<T>(sql: string, ...params: unknown[]): T | undefined {
    return this.db.prepare(sql).get(...(params as never[])) as T | undefined;
  }

  all<T>(sql: string, ...params: unknown[]): T[] {
    return this.db.prepare(sql).all(...(params as never[])) as T[];
  }

  run(sql: string, ...params: unknown[]): { changes: number } {
    const r = this.db.prepare(sql).run(...(params as never[]));
    return { changes: Number(r.changes) };
  }

  close(): void {
    this.db.close();
  }
}

/** Board files that get a version row on every save (history, FR-21). */
const VERSIONED = /^boards\/[^/]+\/(board|layout)\.json$/;

/** One team's documents in the database: what `.logicboard/` holds in a repo. */
export class SqliteBackend implements StoreBackend {
  constructor(
    private readonly accounts: AccountDb,
    readonly teamId: string,
  ) {}

  get location(): string {
    return `team ${this.teamId}`;
  }

  async readText(path: string): Promise<string | undefined> {
    const bytes = await this.readBytes(path);
    return bytes === undefined ? undefined : Buffer.from(bytes).toString('utf8');
  }

  async readBytes(path: string): Promise<Uint8Array | undefined> {
    return this.accounts.get<{ content: Uint8Array }>(
      'SELECT content FROM documents WHERE team_id = ? AND path = ?',
      this.teamId,
      path,
    )?.content;
  }

  async write(path: string, content: string | Uint8Array): Promise<void> {
    const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    const at = new Date().toISOString();
    this.accounts.transaction(() => {
      this.accounts.run(
        `INSERT INTO documents (team_id, path, content, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (team_id, path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
        this.teamId,
        path,
        bytes,
        at,
      );
      if (VERSIONED.test(path))
        this.accounts.run(
          'INSERT INTO document_versions (team_id, path, content, created_at) VALUES (?, ?, ?, ?)',
          this.teamId,
          path,
          bytes,
          at,
        );
    });
  }

  async list(dir: string, kind: 'dirs' | 'files'): Promise<string[]> {
    const prefix = `${dir.replace(/\/$/, '')}/`;
    const rows = this.accounts.all<{ path: string }>(
      'SELECT path FROM documents WHERE team_id = ? AND substr(path, 1, ?) = ?',
      this.teamId,
      prefix.length,
      prefix,
    );
    const out = new Set<string>();
    for (const { path } of rows) {
      const rest = path.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (kind === 'dirs' && slash > 0) out.add(rest.slice(0, slash));
      if (kind === 'files' && slash < 0) out.add(rest);
    }
    return [...out].sort();
  }

  async exists(path: string): Promise<boolean> {
    const clean = path.replace(/\/$/, '');
    return !!this.accounts.get(
      'SELECT 1 FROM documents WHERE team_id = ? AND (path = ? OR substr(path, 1, ?) = ?) LIMIT 1',
      this.teamId,
      clean,
      clean.length + 1,
      `${clean}/`,
    );
  }

  /** Saved versions of a document, newest first (history, FR-21). */
  versions(path: string, limit = 200): Array<{ id: number; at: string }> {
    return this.accounts
      .all<{ id: number; created_at: string }>(
        'SELECT id, created_at FROM document_versions WHERE team_id = ? AND path = ? ORDER BY id DESC LIMIT ?',
        this.teamId,
        path,
        limit,
      )
      .map((r) => ({ id: Number(r.id), at: r.created_at }));
  }

  /** One saved version of a document, or the latest one at or before a version id of another document. */
  version(path: string, id: number): string | undefined {
    const row = this.accounts.get<{ content: Uint8Array }>(
      'SELECT content FROM document_versions WHERE team_id = ? AND path = ? AND id <= ? ORDER BY id DESC LIMIT 1',
      this.teamId,
      path,
      id,
    );
    return row ? Buffer.from(row.content).toString('utf8') : undefined;
  }
}
