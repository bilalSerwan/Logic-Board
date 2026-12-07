import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { LogicBoardError } from '@logicboard/core';
import type { AccountDb } from './db.js';

/**
 * People, teams and sign-in for the account server (Phase 7). Passwords are hashed with scrypt;
 * session and invite tokens are random and only their SHA-256 is stored, so a copy of the
 * database does not let anyone sign in.
 */

export interface User {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  createdAt: string;
}

export type Role = 'owner' | 'member';

export interface TeamInfo {
  id: string;
  name: string;
  role: Role;
}

export interface AccountsOptions {
  /** Anyone may create an account without an invite (default true). The first account always may. */
  openSignup?: boolean;
  now?: () => Date;
}

export const SESSION_DAYS = 30;
const MIN_PASSWORD = 8;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60_000;

export const sha256 = (token: string): string => createHash('sha256').update(token).digest('hex');
export const newId = (prefix: string): string => `${prefix}_${randomBytes(9).toString('base64url')}`;
export const newSecret = (prefix: string): string => `${prefix}_${randomBytes(24).toString('base64url')}`;

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

function scryptAsync(password: string, salt: Buffer, N: number, r: number, p: number, keylen: number) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, keylen, { N, r, p, maxmem: 64 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

/** "scrypt$N$r$p$salt$hash" (base64url), so the cost can be raised later without breaking old hashes. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const { N, r, p, keylen } = SCRYPT;
  const key = await scryptAsync(password, salt, N, r, p, keylen);
  return ['scrypt', N, r, p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, n, r, p, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64url');
  const got = await scryptAsync(password, Buffer.from(salt, 'base64url'), +n!, +r!, +p!, want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function cleanEmail(email: string): string {
  const e = email.trim().toLowerCase();
  if (!EMAIL.test(e) || e.length > 200) throw new LogicBoardError('INVALID', 'Enter a valid email address.');
  return e;
}

export function cleanName(name: string, what = 'Name'): string {
  const n = name.trim().replace(/\s+/g, ' ');
  if (!n || n.length > 80) throw new LogicBoardError('INVALID', `${what} must be 1 to 80 characters.`);
  return n;
}

export function checkPassword(password: string): void {
  if (password.length < MIN_PASSWORD)
    throw new LogicBoardError('INVALID', `Use a password of at least ${MIN_PASSWORD} characters.`);
  if (password.length > 200) throw new LogicBoardError('INVALID', 'That password is too long.');
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  is_admin: number;
  created_at: string;
}

const toUser = (r: UserRow): User => ({
  id: r.id,
  email: r.email,
  name: r.name,
  isAdmin: !!r.is_admin,
  createdAt: r.created_at,
});

export class Accounts {
  readonly openSignup: boolean;
  private readonly now: () => Date;
  /** Failed sign-ins per email and per address, to slow down password guessing. */
  private readonly failures = new Map<string, { count: number; until: number }>();

  constructor(
    readonly db: AccountDb,
    opts: AccountsOptions = {},
  ) {
    this.openSignup = opts.openSignup ?? true;
    this.now = opts.now ?? (() => new Date());
  }

  private iso(offsetMs = 0): string {
    return new Date(this.now().getTime() + offsetMs).toISOString();
  }

  get hasUsers(): boolean {
    return !!this.db.get('SELECT 1 FROM users LIMIT 1');
  }

  /** Whether someone without an invite may sign up now. */
  get signupOpen(): boolean {
    return this.openSignup || !this.hasUsers;
  }

  user(id: string): User | undefined {
    const row = this.db.get<UserRow>('SELECT * FROM users WHERE id = ?', id);
    return row ? toUser(row) : undefined;
  }

  userByEmail(email: string): User | undefined {
    const row = this.db.get<UserRow>('SELECT * FROM users WHERE email = ?', email.trim().toLowerCase());
    return row ? toUser(row) : undefined;
  }

  /**
   * Create an account. The first account becomes the server's admin. Without `join` (an invite,
   * see invites), the person gets a team of their own to start in.
   */
  async signUp(input: {
    email: string;
    name: string;
    password: string;
    /** Called inside the same transaction to join an invited team instead of creating one. */
    join?: (userId: string) => void;
  }): Promise<User> {
    const email = cleanEmail(input.email);
    const name = cleanName(input.name);
    checkPassword(input.password);
    if (!input.join && !this.signupOpen)
      throw new LogicBoardError(
        'FORBIDDEN',
        'Sign-up on this server needs an invite link. Ask a team owner to send you one.',
      );
    const hash = await hashPassword(input.password);
    const id = newId('u');
    this.db.transaction(() => {
      if (this.db.get('SELECT 1 FROM users WHERE email = ?', email))
        throw new LogicBoardError('CONFLICT', 'An account with this email already exists. Sign in instead.');
      const admin = this.hasUsers ? 0 : 1;
      this.db.run(
        'INSERT INTO users (id, email, name, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        id,
        email,
        name,
        hash,
        admin,
        this.iso(),
      );
      if (input.join) input.join(id);
      else this.insertTeam(id, `${name.split(' ')[0]}'s team`);
    });
    return this.user(id)!;
  }

  /** Check email and password. Too many failures for an email or address answer RATE_LIMITED. */
  async signIn(emailInput: string, password: string, address = ''): Promise<User> {
    const email = emailInput.trim().toLowerCase();
    const keys = [`e:${email}`, `a:${address}`];
    const at = this.now().getTime();
    for (const key of keys) {
      const f = this.failures.get(key);
      if (f && f.until > at && f.count >= MAX_FAILURES)
        throw new LogicBoardError(
          'RATE_LIMITED',
          `Too many sign-in attempts. Try again in ${Math.ceil((f.until - at) / 60_000)} minutes.`,
        );
    }
    const row = this.db.get<UserRow>('SELECT * FROM users WHERE email = ?', email);
    // Hash even for unknown emails, so the answer time does not tell which emails have accounts.
    const ok = row
      ? await verifyPassword(password, row.password_hash)
      : (await hashPassword(password), false);
    if (!row || !ok) {
      for (const key of keys) {
        const f = this.failures.get(key);
        if (!f || f.until <= at) this.failures.set(key, { count: 1, until: at + FAILURE_WINDOW_MS });
        else f.count++;
      }
      throw new LogicBoardError('UNAUTHORIZED', 'Wrong email or password.');
    }
    for (const key of keys) this.failures.delete(key);
    return toUser(row);
  }

  // ---- sessions ---------------------------------------------------------------

  createSession(userId: string): { token: string; expiresAt: string } {
    const token = newSecret('lbs');
    const expiresAt = this.iso(SESSION_DAYS * 24 * 3600_000);
    this.db.run(
      'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      sha256(token),
      userId,
      this.iso(),
      expiresAt,
    );
    return { token, expiresAt };
  }

  sessionUser(token: string): User | undefined {
    const row = this.db.get<UserRow>(
      `SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id
       WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
      sha256(token),
      this.iso(),
    );
    return row ? toUser(row) : undefined;
  }

  endSession(token: string): void {
    this.db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
  }

  /** Sign a person out everywhere, except the session they are using (if given). */
  endSessions(userId: string, keepToken?: string): void {
    this.db.run(
      'DELETE FROM sessions WHERE user_id = ? AND token_hash != ?',
      userId,
      keepToken ? sha256(keepToken) : '',
    );
  }

  // ---- profile ----------------------------------------------------------------

  rename(userId: string, name: string): User {
    this.db.run('UPDATE users SET name = ? WHERE id = ?', cleanName(name), userId);
    return this.user(userId)!;
  }

  async changePassword(userId: string, current: string, next: string, keepToken?: string): Promise<void> {
    const row = this.db.get<UserRow>('SELECT * FROM users WHERE id = ?', userId);
    if (!row || !(await verifyPassword(current, row.password_hash)))
      throw new LogicBoardError('UNAUTHORIZED', 'Your current password is not right.');
    await this.setPassword(userId, next, keepToken);
  }

  /** Set a new password and sign out every other session. */
  async setPassword(userId: string, next: string, keepToken?: string): Promise<void> {
    checkPassword(next);
    this.db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(next), userId);
    this.endSessions(userId, keepToken);
  }

  // ---- teams ------------------------------------------------------------------

  private insertTeam(ownerId: string, name: string): TeamInfo {
    const id = newId('t');
    const at = this.iso();
    this.db.run('INSERT INTO teams (id, name, created_at) VALUES (?, ?, ?)', id, name, at);
    this.db.run(
      'INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      id,
      ownerId,
      'owner',
      at,
    );
    return { id, name, role: 'owner' };
  }

  createTeam(ownerId: string, name: string): TeamInfo {
    const clean = cleanName(name, 'Team name');
    return this.db.transaction(() => this.insertTeam(ownerId, clean));
  }

  teams(userId: string): TeamInfo[] {
    return this.db.all<TeamInfo>(
      `SELECT teams.id, teams.name, memberships.role FROM memberships
       JOIN teams ON teams.id = memberships.team_id
       WHERE memberships.user_id = ? ORDER BY memberships.created_at, teams.name`,
      userId,
    );
  }

  role(userId: string, teamId: string): Role | undefined {
    return this.db.get<{ role: Role }>(
      'SELECT role FROM memberships WHERE user_id = ? AND team_id = ?',
      userId,
      teamId,
    )?.role;
  }

  renameTeam(teamId: string, name: string): void {
    this.db.run('UPDATE teams SET name = ? WHERE id = ?', cleanName(name, 'Team name'), teamId);
  }
}
