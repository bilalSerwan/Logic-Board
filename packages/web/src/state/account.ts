import { create } from 'zustand';

/** The account server's view of the signed-in person (Phase 7). Local and team mode have none. */

export type Role = 'owner' | 'member';
export interface User {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
}
export interface Team {
  id: string;
  name: string;
  role: Role;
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
  createdAt: string;
  expiresAt: string;
}
export interface InviteInfo {
  teamId: string;
  teamName: string;
  invitedBy: string;
  email: string | null;
  role: Role;
}

export interface AuthState {
  /** loading until /api/auth/state answers; local and team servers have no accounts. */
  mode: 'loading' | 'local' | 'team' | 'accounts';
  signupOpen: boolean;
  firstUser: boolean;
  user: User | undefined;
  teams: Team[];
}

export const useAccount = create<AuthState>(() => ({
  mode: 'loading',
  signupOpen: false,
  firstUser: false,
  user: undefined,
  teams: [],
}));

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message: string } };
  if (!res.ok) throw new Error(data.error?.message ?? `${method} ${url} failed (${res.status})`);
  return data;
}

interface Me {
  user: User;
  teams: Team[];
}

const signedIn = (me: Me) => useAccount.setState({ user: me.user, teams: me.teams });

const TEAM_COOKIE = 'lb_team';

/** The team this browser works in: the cookie the server set, or the first team. */
export function currentTeam(): Team | undefined {
  const { teams } = useAccount.getState();
  const id = /(?:^|;\s*)lb_team=([^;]+)/.exec(document.cookie)?.[1];
  return teams.find((t) => t.id === (id && decodeURIComponent(id))) ?? teams[0];
}

export interface ApiToken {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export const account = {
  async load(): Promise<AuthState['mode']> {
    const res = await fetch('/api/auth/state');
    // An older server without the route: local mode.
    const state = res.ok
      ? ((await res.json()) as Partial<AuthState> & { mode: AuthState['mode'] })
      : { mode: 'local' as const };
    useAccount.setState({
      mode: state.mode,
      signupOpen: !!state.signupOpen,
      firstUser: !!state.firstUser,
      user: state.user,
      teams: state.teams ?? [],
    });
    return state.mode;
  },
  signIn: async (email: string, password: string) =>
    signedIn(await call<Me>('POST', '/api/auth/signin', { email, password })),
  signUp: async (input: { email: string; name: string; password: string; invite?: string | undefined }) =>
    signedIn(await call<Me>('POST', '/api/auth/signup', input)),
  async signOut(): Promise<void> {
    await call('POST', '/api/auth/signout');
    document.cookie = `${TEAM_COOKIE}=; Max-Age=0; Path=/`;
    location.hash = '';
    location.reload();
  },
  rename: async (name: string) => signedIn(await call<Me>('PATCH', '/api/auth/me', { name })),
  changePassword: (current: string, next: string) => call('POST', '/api/auth/password', { current, next }),
  /** Switch team: the server remembers it in a cookie; reload so every view opens the new team. */
  async selectTeam(id: string): Promise<void> {
    await call('POST', `/api/auth/teams/${encodeURIComponent(id)}/select`);
    location.hash = '';
    location.reload();
  },
  createTeam: (name: string) => call<Team>('POST', '/api/auth/teams', { name }),
  inviteInfo: (token: string) => call<InviteInfo>('GET', `/api/auth/invites/${encodeURIComponent(token)}`),
  acceptInvite: async (token: string) =>
    signedIn(
      await call<Me & { team: Team }>('POST', `/api/auth/invites/${encodeURIComponent(token)}/accept`),
    ),
  resetInfo: (token: string) =>
    call<{ email: string; name: string }>('GET', `/api/auth/reset/${encodeURIComponent(token)}`),
  useReset: async (token: string, password: string) =>
    signedIn(await call<Me>('POST', `/api/auth/reset/${encodeURIComponent(token)}`, { password })),

  tokens: () => call<ApiToken[]>('GET', '/api/auth/tokens'),
  createToken: (name: string) =>
    call<{ token: string; info: ApiToken }>('POST', '/api/auth/tokens', { name }),
  revokeToken: (id: string) => call('DELETE', `/api/auth/tokens/${encodeURIComponent(id)}`),
  deviceInfo: (code: string) =>
    call<{ userCode: string; client: string; device: string }>(
      'GET',
      `/api/auth/device/${encodeURIComponent(code)}`,
    ),
  approveDevice: (code: string) => call('POST', `/api/auth/device/${encodeURIComponent(code)}/approve`),
  denyDevice: (code: string) => call('POST', `/api/auth/device/${encodeURIComponent(code)}/deny`),

  team: () => call<{ team: Team; members: Member[]; invites: Invite[] }>('GET', '/api/team'),
  renameTeam: (name: string) => call('PATCH', '/api/team', { name }),
  invite: (email: string, role: Role) =>
    call<{ invite: Invite; url: string }>('POST', '/api/team/invites', { email, role }),
  revokeInvite: (id: string) => call('DELETE', `/api/team/invites/${encodeURIComponent(id)}`),
  setRole: (userId: string, role: Role) =>
    call('PATCH', `/api/team/members/${encodeURIComponent(userId)}`, { role }),
  removeMember: (userId: string) => call('DELETE', `/api/team/members/${encodeURIComponent(userId)}`),
  resetLink: (userId: string) =>
    call<{ url: string; expiresAt: string }>(
      'POST',
      `/api/team/members/${encodeURIComponent(userId)}/reset-link`,
    ),
};

export type LinkKind = 'invite' | 'reset' | 'device';

/** `#/invite/<token>`, `#/reset/<token>` or `#/device/<code>` (logicboard login) links. */
export function linkFromHash(): { kind: LinkKind; token: string } | undefined {
  const m = /^#\/(invite|reset|device)\/([^/]+)$/.exec(location.hash);
  return m ? { kind: m[1] as LinkKind, token: decodeURIComponent(m[2]!) } : undefined;
}
