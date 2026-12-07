import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  account,
  currentTeam,
  useAccount,
  type ApiToken,
  type Invite,
  type Member,
  type Role,
  type Team,
} from '../state/account';
import { showToast } from '../state/store';

/** Team and Account settings on the account server (Phase 7). */

export type SettingsTab = 'team' | 'account';

export function SettingsDialog({ tab, onClose }: { tab: SettingsTab; onClose: () => void }) {
  const [current, setCurrent] = useState(tab);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="settings"
      aria-label="Settings"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current.close()}
    >
      <div className="settings-head">
        <div className="segmented" role="tablist">
          <button
            role="tab"
            aria-selected={current === 'team'}
            className={current === 'team' ? 'on' : ''}
            onClick={() => setCurrent('team')}
          >
            Team
          </button>
          <button
            role="tab"
            aria-selected={current === 'account'}
            className={current === 'account' ? 'on' : ''}
            onClick={() => setCurrent('account')}
          >
            Account
          </button>
        </div>
        <button className="btn icon" aria-label="Close settings" onClick={() => ref.current?.close()}>
          ✕
        </button>
      </div>
      <div className="settings-body">{current === 'team' ? <TeamSettings /> : <AccountSettings />}</div>
    </dialog>
  );
}

async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
    return undefined;
  }
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${what} copied`);
  } catch {
    // Clipboard blocked (http on another host): the link stays on screen to copy by hand.
  }
}

function TeamSettings() {
  const me = useAccount((s) => s.user);
  const [data, setData] = useState<{ team: Team; members: Member[]; invites: Invite[] }>();
  const [link, setLink] = useState<{ label: string; url: string }>();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('member');
  const reload = useCallback(() => void run(account.team).then((d) => d && setData(d)), []);
  useEffect(reload, [reload]);
  if (!data) return <p className="settings-hint">Loading…</p>;
  const owner = data.team.role === 'owner';

  const invite = async (e: FormEvent) => {
    e.preventDefault();
    const made = await run(() => account.invite(email.trim(), role));
    if (!made) return;
    setLink({
      label: email.trim() ? `Invite link for ${email.trim()}` : 'Invite link (anyone with it can join once)',
      url: made.url,
    });
    void copy(made.url, 'Invite link');
    setEmail('');
    reload();
  };

  return (
    <div className="settings-section">
      <h2>{data.team.name}</h2>
      <p className="settings-hint">
        {owner
          ? 'You own this team: invite people, change roles and remove members.'
          : 'You are a member of this team.'}
      </p>

      {owner && (
        <form className="settings-row invite-form" onSubmit={(e) => void invite(e)}>
          <input
            className="insp-input"
            type="email"
            placeholder="Email (optional: link works for anyone once)"
            aria-label="Invite email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <select
            className="insp-input"
            aria-label="Role"
            value={role}
            onChange={(e) => setRole(e.target.value as Role)}
          >
            <option value="member">Member</option>
            <option value="owner">Owner</option>
          </select>
          <button className="btn primary">Create invite link</button>
        </form>
      )}
      {link && (
        <div className="link-box" role="status">
          <span className="settings-hint">
            {link.label}. Valid for 7 days, one use. Send it in Slack or WhatsApp.
          </span>
          <div className="settings-row">
            <input
              className="insp-input mono"
              readOnly
              value={link.url}
              aria-label="Link"
              onFocus={(e) => e.currentTarget.select()}
            />
            <button className="btn" onClick={() => void copy(link.url, 'Link')}>
              Copy
            </button>
          </div>
        </div>
      )}

      <h3>Members</h3>
      <ul className="member-list" aria-label="Members">
        {data.members.map((m) => (
          <li key={m.id}>
            <span className="member-name">
              {m.name}
              {m.id === me?.id ? ' (you)' : ''}
              <span className="settings-hint">{m.email}</span>
            </span>
            {owner && m.id !== me?.id ? (
              <>
                <select
                  className="insp-input"
                  aria-label={`Role of ${m.name}`}
                  value={m.role}
                  onChange={(e) => void run(() => account.setRole(m.id, e.target.value as Role)).then(reload)}
                >
                  <option value="member">Member</option>
                  <option value="owner">Owner</option>
                </select>
                <button
                  className="btn"
                  title="A one-time link to choose a new password (24 hours)"
                  onClick={() =>
                    void run(() => account.resetLink(m.id)).then((r) => {
                      if (!r) return;
                      setLink({ label: `Password reset link for ${m.name}`, url: r.url });
                      void copy(r.url, 'Reset link');
                    })
                  }
                >
                  Reset password
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    if (confirm(`Remove ${m.name} from ${data.team.name}?`))
                      void run(() => account.removeMember(m.id)).then(reload);
                  }}
                >
                  Remove
                </button>
              </>
            ) : (
              <span className="chip">{m.role}</span>
            )}
          </li>
        ))}
      </ul>

      {owner && data.invites.length > 0 && (
        <>
          <h3>Open invites</h3>
          <ul className="member-list" aria-label="Open invites">
            {data.invites.map((i) => (
              <li key={i.id}>
                <span className="member-name">
                  {i.email ?? 'Anyone with the link'}
                  <span className="settings-hint">
                    {i.role} · expires {new Date(i.expiresAt).toLocaleDateString()}
                  </span>
                </span>
                <button
                  className="btn"
                  onClick={() => void run(() => account.revokeInvite(i.id)).then(reload)}
                >
                  Cancel
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Leave</h3>
      <div className="settings-row">
        <button
          className="btn"
          onClick={() => {
            if (me && confirm(`Leave ${data.team.name}? You will need a new invite to come back.`))
              void run(() => account.removeMember(me.id)).then((ok) => ok && location.reload());
          }}
        >
          Leave {data.team.name}
        </button>
      </div>
    </div>
  );
}

function AccountSettings() {
  const user = useAccount((s) => s.user);
  const [name, setName] = useState(user?.name ?? '');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  if (!user) return null;
  return (
    <div className="settings-section">
      <h2>{user.email}</h2>
      {user.isAdmin && <p className="settings-hint">You are this server’s admin.</p>}
      <h3>Name</h3>
      <form
        className="settings-row"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => account.rename(name)).then(() => showToast('Name saved'));
        }}
      >
        <input
          className="insp-input"
          aria-label="Your name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="btn">Save</button>
      </form>
      <h3>Password</h3>
      <form
        className="settings-row"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => account.changePassword(current, next)).then((ok) => {
            if (!ok) return;
            setCurrent('');
            setNext('');
            showToast('Password changed. Your other devices were signed out.');
          });
        }}
      >
        <input
          className="insp-input"
          type="password"
          autoComplete="current-password"
          placeholder="Current password"
          aria-label="Current password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
        <input
          className="insp-input"
          type="password"
          autoComplete="new-password"
          placeholder="New password (8+ characters)"
          aria-label="New password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
        <button className="btn">Change</button>
      </form>
      <ApiTokens />
      <h3>Sign out</h3>
      <div className="settings-row">
        <button className="btn" onClick={() => void run(account.signOut)}>
          Sign out
        </button>
      </div>
    </div>
  );
}

/** Sidebar footer on the account server: who you are, the team switcher, settings. */
export function AccountBar() {
  const user = useAccount((s) => s.user);
  const teams = useAccount((s) => s.teams);
  const [open, setOpen] = useState<SettingsTab>();
  if (!user) return null;
  const team = currentTeam();
  return (
    <div className="account-bar">
      <select
        className="team-switch"
        aria-label="Team"
        value={team?.id ?? ''}
        onChange={(e) => {
          if (e.target.value === '+') {
            const name = prompt('Name of the new team');
            if (name?.trim())
              void run(() => account.createTeam(name)).then((t) => t && account.selectTeam(t.id));
            e.target.value = team?.id ?? '';
          } else void run(() => account.selectTeam(e.target.value));
        }}
      >
        {teams.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
        <option value="+">+ New team…</option>
      </select>
      <div className="account-actions">
        <button className="linkish" onClick={() => setOpen('team')}>
          Team
        </button>
        <button className="linkish" onClick={() => setOpen('account')} title={user.email}>
          {user.name}
        </button>
      </div>
      {open && <SettingsDialog tab={open} onClose={() => setOpen(undefined)} />}
    </div>
  );
}

/** Personal API tokens for agents and scripts (logicboard login makes one per computer). */
function ApiTokens() {
  const [tokens, setTokens] = useState<ApiToken[]>();
  const [name, setName] = useState('');
  const [fresh, setFresh] = useState<string>();
  const reload = useCallback(() => void run(account.tokens).then((t) => t && setTokens(t)), []);
  useEffect(reload, [reload]);
  return (
    <>
      <h3>API tokens</h3>
      <p className="settings-hint">
        For agents and scripts: send <code>Authorization: Bearer lbp_…</code>. Or run{' '}
        <code>npx logicboard login {location.origin}</code> to make one for your computer.
      </p>
      <form
        className="settings-row"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => account.createToken(name || 'API token')).then((r) => {
            if (!r) return;
            setFresh(r.token);
            setName('');
            reload();
          });
        }}
      >
        <input
          className="insp-input"
          placeholder="Token name, e.g. CI or Cursor"
          aria-label="Token name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="btn">Create token</button>
      </form>
      {fresh && (
        <div className="link-box" role="status">
          <span className="settings-hint">Copy it now: it is shown only once.</span>
          <div className="settings-row">
            <input
              className="insp-input mono"
              readOnly
              value={fresh}
              aria-label="New token"
              onFocus={(e) => e.currentTarget.select()}
            />
            <button className="btn" onClick={() => void copy(fresh, 'Token')}>
              Copy
            </button>
          </div>
        </div>
      )}
      {tokens && tokens.length > 0 && (
        <ul className="member-list" aria-label="API tokens">
          {tokens.map((t) => (
            <li key={t.id}>
              <span className="member-name">
                {t.name}
                <span className="settings-hint">
                  created {new Date(t.createdAt).toLocaleDateString()} ·{' '}
                  {t.lastUsedAt ? `last used ${new Date(t.lastUsedAt).toLocaleString()}` : 'never used'}
                </span>
              </span>
              <button
                className="btn"
                onClick={() => {
                  if (confirm(`Revoke "${t.name}"? Agents using it stop working.`))
                    void run(() => account.revokeToken(t.id)).then(reload);
                }}
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
