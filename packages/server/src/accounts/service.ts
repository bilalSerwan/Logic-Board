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

export interface Member {
  id: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
}

export interface Invite {
  id: string;
  email: string | null;
  role: Role;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
}

/** What an invite link shows before someone joins. */
export interface InviteInfo {
  teamId: string;
  teamName: string;
  invitedBy: string;
  email: string | null;
  role: Role;
  expiresAt: string;
}

export interface ApiToken {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export const SESSION_DAYS = 30;
export const INVITE_DAYS = 7;
export const RESET_HOURS = 24;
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

  // ---- members ----------------------------------------------------------------

  members(teamId: string): Member[] {
    return this.db.all<Member>(
      `SELECT users.id, users.name, users.email, memberships.role, memberships.created_at AS joinedAt
       FROM memberships JOIN users ON users.id = memberships.user_id
       WHERE memberships.team_id = ? ORDER BY memberships.role DESC, users.name`,
      teamId,
    );
  }

  private owners(teamId: string): number {
    return Number(
      this.db.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM memberships WHERE team_id = ? AND role = 'owner'",
        teamId,
      )?.n ?? 0,
    );
  }

  setRole(teamId: string, userId: string, role: Role): void {
    this.db.transaction(() => {
      const current = this.role(userId, teamId);
      if (!current) throw new LogicBoardError('NOT_FOUND', 'That person is not in this team.');
      if (current === 'owner' && role !== 'owner' && this.owners(teamId) === 1)
        throw new LogicBoardError(
          'CONFLICT',
          'A team needs at least one owner. Make someone else owner first.',
        );
      this.db.run('UPDATE memberships SET role = ? WHERE team_id = ? AND user_id = ?', role, teamId, userId);
    });
  }

  /** Remove someone from a team (or leave it). The last owner cannot go. */
  removeMember(teamId: string, userId: string): void {
    this.db.transaction(() => {
      const current = this.role(userId, teamId);
      if (!current) throw new LogicBoardError('NOT_FOUND', 'That person is not in this team.');
      if (current === 'owner' && this.owners(teamId) === 1)
        throw new LogicBoardError(
          'CONFLICT',
          'The last owner cannot leave the team. Make someone else owner first.',
        );
      this.db.run('DELETE FROM memberships WHERE team_id = ? AND user_id = ?', teamId, userId);
    });
  }

  // ---- invites ----------------------------------------------------------------

  /** An invite link's token: valid for 7 days, one use, optionally for one email address. */
  createInvite(
    teamId: string,
    byUserId: string,
    opts: { email?: string | undefined; role?: Role } = {},
  ): { invite: Invite; token: string } {
    const token = newSecret('lbi');
    const invite: Invite = {
      id: newId('i'),
      email: opts.email ? cleanEmail(opts.email) : null,
      role: opts.role ?? 'member',
      createdBy: byUserId,
      createdAt: this.iso(),
      expiresAt: this.iso(INVITE_DAYS * 24 * 3600_000),
    };
    this.db.run(
      `INSERT INTO invites (id, team_id, token_hash, email, role, created_by, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      invite.id,
      teamId,
      sha256(token),
      invite.email,
      invite.role,
      byUserId,
      invite.createdAt,
      invite.expiresAt,
    );
    return { invite, token };
  }

  /** Invites that can still be used. */
  invites(teamId: string): Invite[] {
    return this.db.all<Invite>(
      `SELECT id, email, role, created_by AS createdBy, created_at AS createdAt, expires_at AS expiresAt
       FROM invites WHERE team_id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
       ORDER BY created_at DESC`,
      teamId,
      this.iso(),
    );
  }

  revokeInvite(teamId: string, inviteId: string): void {
    const r = this.db.run(
      'UPDATE invites SET revoked_at = ? WHERE id = ? AND team_id = ? AND revoked_at IS NULL',
      this.iso(),
      inviteId,
      teamId,
    );
    if (!r.changes) throw new LogicBoardError('NOT_FOUND', 'No such invite.');
  }

  /** What an invite link is for; throws with a reason when it cannot be used. */
  inviteInfo(token: string): InviteInfo {
    const row = this.db.get<{
      team_id: string;
      team_name: string;
      inviter: string;
      email: string | null;
      role: Role;
      expires_at: string;
      used_at: string | null;
      revoked_at: string | null;
    }>(
      `SELECT invites.team_id, teams.name AS team_name, users.name AS inviter, invites.email, invites.role,
              invites.expires_at, invites.used_at, invites.revoked_at
       FROM invites JOIN teams ON teams.id = invites.team_id JOIN users ON users.id = invites.created_by
       WHERE invites.token_hash = ?`,
      sha256(token),
    );
    if (!row) throw new LogicBoardError('NOT_FOUND', 'This invite link is not valid. Ask for a new one.');
    if (row.used_at)
      throw new LogicBoardError('CONFLICT', 'This invite link was already used. Ask for a new one.');
    if (row.revoked_at)
      throw new LogicBoardError('CONFLICT', 'This invite link was cancelled. Ask for a new one.');
    if (row.expires_at <= this.iso())
      throw new LogicBoardError('CONFLICT', 'This invite link has expired. Ask for a new one.');
    return {
      teamId: row.team_id,
      teamName: row.team_name,
      invitedBy: row.inviter,
      email: row.email,
      role: row.role,
      expiresAt: row.expires_at,
    };
  }

  /**
   * Join the invite's team. Runs inside the caller's transaction when there is one (sign-up with
   * an invite), so a refused invite also refuses the new account.
   */
  useInvite(token: string, userId: string): TeamInfo {
    const info = this.inviteInfo(token);
    const user = this.user(userId);
    if (!user) throw new LogicBoardError('NOT_FOUND', 'No such account.');
    if (info.email && info.email !== user.email)
      throw new LogicBoardError(
        'FORBIDDEN',
        `This invite is for ${info.email}. Sign in with that email, or ask for an invite for ${user.email}.`,
      );
    const existing = this.role(userId, info.teamId);
    if (existing) return { id: info.teamId, name: info.teamName, role: existing };
    const at = this.iso();
    this.db.run(
      'INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      info.teamId,
      userId,
      info.role,
      at,
    );
    this.db.run(
      'UPDATE invites SET used_at = ?, used_by = ? WHERE token_hash = ?',
      at,
      userId,
      sha256(token),
    );
    return { id: info.teamId, name: info.teamName, role: info.role };
  }

  acceptInvite(token: string, userId: string): TeamInfo {
    return this.db.transaction(() => this.useInvite(token, userId));
  }

  // ---- password reset links -----------------------------------------------------

  /** Who may make a reset link for someone: the admin, or an owner of a team they are in. */
  canReset(byUserId: string, userId: string): boolean {
    if (this.user(byUserId)?.isAdmin) return true;
    return !!this.db.get(
      `SELECT 1 FROM memberships a JOIN memberships b ON a.team_id = b.team_id
       WHERE a.user_id = ? AND a.role = 'owner' AND b.user_id = ?`,
      byUserId,
      userId,
    );
  }

  createResetLink(byUserId: string, userId: string): { token: string; expiresAt: string } {
    if (!this.user(userId)) throw new LogicBoardError('NOT_FOUND', 'No such account.');
    if (!this.canReset(byUserId, userId))
      throw new LogicBoardError('FORBIDDEN', 'Only a team owner or the admin can reset a password.');
    const token = newSecret('lbr');
    const expiresAt = this.iso(RESET_HOURS * 3600_000);
    this.db.run(
      'INSERT INTO password_resets (token_hash, user_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
      sha256(token),
      userId,
      byUserId,
      this.iso(),
      expiresAt,
    );
    return { token, expiresAt };
  }

  /** The account a reset link is for, if it can still be used. */
  resetUser(token: string): User | undefined {
    const row = this.db.get<{ user_id: string }>(
      'SELECT user_id FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?',
      sha256(token),
      this.iso(),
    );
    return row ? this.user(row.user_id) : undefined;
  }

  async useResetLink(token: string, password: string): Promise<User> {
    const user = this.resetUser(token);
    if (!user)
      throw new LogicBoardError('NOT_FOUND', 'This reset link is not valid any more. Ask for a new one.');
    checkPassword(password);
    const hash = await hashPassword(password);
    this.db.transaction(() => {
      this.db.run('UPDATE users SET password_hash = ? WHERE id = ?', hash, user.id);
      this.db.run('UPDATE password_resets SET used_at = ? WHERE token_hash = ?', this.iso(), sha256(token));
      this.db.run('DELETE FROM sessions WHERE user_id = ?', user.id);
    });
    return user;
  }

  // ---- personal API tokens (agents, CLI, CI) ---------------------------------------

  /** A token is shown once (lbp_…); only its hash is kept. */
  createApiToken(userId: string, name: string): { token: string; info: ApiToken } {
    const token = newSecret('lbp');
    const info: ApiToken = {
      id: newId('k'),
      name: cleanName(name, 'Token name'),
      createdAt: this.iso(),
      lastUsedAt: null,
    };
    this.db.run(
      'INSERT INTO api_tokens (id, user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)',
      info.id,
      userId,
      info.name,
      sha256(token),
      info.createdAt,
    );
    return { token, info };
  }

  apiTokens(userId: string): ApiToken[] {
    return this.db.all<ApiToken>(
      `SELECT id, name, created_at AS createdAt, last_used_at AS lastUsedAt FROM api_tokens
       WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC`,
      userId,
    );
  }

  revokeApiToken(userId: string, tokenId: string): void {
    const r = this.db.run(
      'UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
      this.iso(),
      tokenId,
      userId,
    );
    if (!r.changes) throw new LogicBoardError('NOT_FOUND', 'No such token.');
  }

  /** The person a token belongs to; records when it was last used (at most once a minute). */
  tokenUser(token: string): { user: User; tokenId: string } | undefined {
    const row = this.db.get<UserRow & { token_id: string; last_used_at: string | null }>(
      `SELECT users.*, api_tokens.id AS token_id, api_tokens.last_used_at FROM api_tokens
       JOIN users ON users.id = api_tokens.user_id
       WHERE api_tokens.token_hash = ? AND api_tokens.revoked_at IS NULL`,
      sha256(token),
    );
    if (!row) return undefined;
    const at = this.iso();
    if (!row.last_used_at || Date.parse(at) - Date.parse(row.last_used_at) > 60_000)
      this.db.run('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', at, row.token_id);
    return { user: toUser(row), tokenId: row.token_id };
  }
}
