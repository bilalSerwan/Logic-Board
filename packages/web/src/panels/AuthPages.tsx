import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { account, useAccount, type InviteInfo } from '../state/account';

/** Sign-in, sign-up, invite and password-reset pages of the account server (Phase 7). */

function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="auth">
      <div className="auth-card">
        <div className="auth-logo">
          <span className="logo" aria-hidden>
            LB
          </span>
          LogicBoard
        </div>
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

function useSubmit(fn: () => Promise<void>) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, submit };
}

const goToBoards = () => {
  location.hash = '';
  location.reload();
};

/** After signing in: back to a login approval that was waiting, else the boards. */
const afterSignIn = () => {
  if (location.hash.startsWith('#/device/')) location.reload();
  else goToBoards();
};

/** Signed out. With an invite token, signing up or in joins that team. */
export function SignInPage({ invite }: { invite?: string | undefined }) {
  const { signupOpen, firstUser } = useAccount();
  const info = useInvite(invite);
  const canSignUp = signupOpen || !!info.data;
  const [mode, setMode] = useState<'in' | 'up'>(firstUser || invite ? 'up' : 'in');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  useEffect(() => {
    if (info.data?.email) setEmail(info.data.email);
  }, [info.data?.email]);

  const { error, busy, submit } = useSubmit(async () => {
    if (mode === 'up') await account.signUp({ email, name, password, ...(info.data ? { invite } : {}) });
    else {
      await account.signIn(email, password);
      if (invite && info.data) await account.acceptInvite(invite);
    }
    afterSignIn();
  });

  const title = firstUser
    ? 'Create the first account'
    : info.data
      ? `Join ${info.data.teamName}`
      : mode === 'up'
        ? 'Create your account'
        : 'Sign in';

  return (
    <AuthCard title={title}>
      {firstUser && <p className="auth-hint">The first account on this server becomes its admin.</p>}
      {info.data && (
        <p className="auth-hint">
          {info.data.invitedBy} invited you to <strong>{info.data.teamName}</strong>
          {info.data.role === 'owner' ? ' as an owner' : ''}.{' '}
          {mode === 'up' ? 'Create an account to join.' : 'Sign in to join.'}
        </p>
      )}
      {info.error && <p className="auth-error">{info.error}</p>}
      <form className="auth-form" onSubmit={(e) => void submit(e)}>
        <label>
          Email
          <input
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        {mode === 'up' && (
          <label>
            Name
            <input autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label>
          Password
          <input
            type="password"
            autoComplete={mode === 'up' ? 'new-password' : 'current-password'}
            required
            minLength={mode === 'up' ? 8 : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary auth-submit" disabled={busy || (mode === 'up' && !canSignUp)}>
          {mode === 'up' ? 'Create account' : 'Sign in'}
        </button>
      </form>
      {!firstUser && (
        <p className="auth-switch">
          {mode === 'in' ? (
            canSignUp ? (
              <>
                New here?{' '}
                <button className="linkish" onClick={() => setMode('up')}>
                  Create an account
                </button>
              </>
            ) : (
              'New here? Ask a team owner for an invite link.'
            )
          ) : (
            <>
              Have an account?{' '}
              <button className="linkish" onClick={() => setMode('in')}>
                Sign in
              </button>
            </>
          )}
        </p>
      )}
      {mode === 'in' && <p className="auth-hint">Forgot your password? Ask a team owner for a reset link.</p>}
    </AuthCard>
  );
}

function useInvite(token: string | undefined): { data?: InviteInfo; error?: string } {
  const [state, setState] = useState<{ data?: InviteInfo; error?: string }>({});
  useEffect(() => {
    if (!token) return;
    account.inviteInfo(token).then(
      (data) => setState({ data }),
      (err: Error) => setState({ error: err.message }),
    );
  }, [token]);
  return state;
}

/** Signed in and opened an invite link. */
export function JoinPage({ invite }: { invite: string }) {
  const user = useAccount((s) => s.user);
  const info = useInvite(invite);
  const { error, busy, submit } = useSubmit(async () => {
    await account.acceptInvite(invite);
    goToBoards();
  });
  return (
    <AuthCard title={info.data ? `Join ${info.data.teamName}` : 'Invite'}>
      {info.error && <p className="auth-error">{info.error}</p>}
      {info.data && (
        <p className="auth-hint">
          {info.data.invitedBy} invited you to <strong>{info.data.teamName}</strong>. You are signed in as{' '}
          {user?.email}.
        </p>
      )}
      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}
      <form className="auth-form" onSubmit={(e) => void submit(e)}>
        <button className="btn primary auth-submit" disabled={busy || !info.data}>
          Join team
        </button>
      </form>
      <p className="auth-switch">
        <button className="linkish" onClick={goToBoards}>
          Back to my boards
        </button>
      </p>
    </AuthCard>
  );
}

export function ResetPage({ token }: { token: string }) {
  const [who, setWho] = useState<{ email: string; name: string }>();
  const [problem, setProblem] = useState<string>();
  const [password, setPassword] = useState('');
  useEffect(() => {
    account.resetInfo(token).then(setWho, (err: Error) => setProblem(err.message));
  }, [token]);
  const { error, busy, submit } = useSubmit(async () => {
    await account.useReset(token, password);
    goToBoards();
  });
  return (
    <AuthCard title="Choose a new password">
      {problem && <p className="auth-error">{problem}</p>}
      {who && <p className="auth-hint">For {who.email}. You will be signed out on your other devices.</p>}
      <form className="auth-form" onSubmit={(e) => void submit(e)}>
        <label>
          New password
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary auth-submit" disabled={busy || !who}>
          Save password
        </button>
      </form>
    </AuthCard>
  );
}

/** `logicboard login`: the CLI shows a code; the signed-in person approves it here. */
export function DevicePage({ code }: { code: string }) {
  const user = useAccount((s) => s.user);
  const [info, setInfo] = useState<{ userCode: string; client: string; device: string }>();
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState<'approved' | 'denied'>();
  useEffect(() => {
    account.deviceInfo(code).then(setInfo, (err: Error) => setProblem(err.message));
  }, [code]);
  const { error, busy, submit } = useSubmit(async () => {
    await account.approveDevice(code);
    setDone('approved');
  });
  return (
    <AuthCard
      title={done === 'approved' ? 'Signed in' : done === 'denied' ? 'Login denied' : 'Approve a login'}
    >
      {problem && <p className="auth-error">{problem}</p>}
      {done === 'approved' && (
        <p className="auth-hint">
          You can go back to your terminal. The token is listed in Account settings, where you can revoke it.
        </p>
      )}
      {done === 'denied' && <p className="auth-hint">Nothing was signed in.</p>}
      {info && !done && (
        <>
          <p className="auth-hint">
            <strong>{info.client}</strong>
            {info.device ? ` on ${info.device}` : ''} wants to use LogicBoard as {user?.name} ({user?.email}).
            Only approve if this code matches the one in your terminal:
          </p>
          <p className="device-code mono">{info.userCode}</p>
          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}
          <form className="auth-form" onSubmit={(e) => void submit(e)}>
            <button className="btn primary auth-submit" disabled={busy}>
              Approve
            </button>
          </form>
          <p className="auth-switch">
            <button
              className="linkish"
              onClick={() =>
                void account.denyDevice(code).then(
                  () => setDone('denied'),
                  () => setDone('denied'),
                )
              }
            >
              Deny
            </button>
          </p>
        </>
      )}
      <p className="auth-switch">
        <button className="linkish" onClick={goToBoards}>
          Back to my boards
        </button>
      </p>
    </AuthCard>
  );
}
