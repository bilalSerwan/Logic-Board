import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { DevicePage, JoinPage, ResetPage, SignInPage } from './panels/AuthPages';
import { account, linkFromHash, useAccount } from './state/account';
import { startConnection, useApp } from './state/store';
import './theme/tokens.css';
import './theme/app.css';

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}
// Fonts are served by the LogicBoard server (copied from the Excalidraw package), not a CDN.
window.EXCALIDRAW_ASSET_PATH = `${location.origin}/`;

const root = createRoot(document.getElementById('root')!);
const render = (node: ReactNode) => root.render(<StrictMode>{node}</StrictMode>);

/** Local and team servers open the boards; the account server first needs a signed-in person. */
async function boot(): Promise<void> {
  const mode = await account.load().catch(() => 'local' as const);
  const link = linkFromHash();
  if (mode === 'accounts') {
    // An invite, reset or login link opened in a tab that is already on LogicBoard.
    window.addEventListener('hashchange', () => {
      if (linkFromHash()) location.reload();
    });
    const user = useAccount.getState().user;
    if (link?.kind === 'reset') return render(<ResetPage token={link.token} />);
    if (!user) return render(<SignInPage invite={link?.kind === 'invite' ? link.token : undefined} />);
    if (link?.kind === 'invite') return render(<JoinPage invite={link.token} />);
    if (link?.kind === 'device') return render(<DevicePage code={link.token} />);
    // Others see your account name on the board.
    useApp.setState({ myName: user.name });
  }
  startConnection();
  render(<App />);
}

void boot();
