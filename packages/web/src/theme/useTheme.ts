import { useEffect, useState } from 'react';
import { useApp } from '../state/store';

/** The theme actually shown: the user's choice, or the OS setting for "system". Also sets <html data-theme>. */
export function useEffectiveTheme(): 'light' | 'dark' {
  const pref = useApp((s) => s.theme);
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const theme = pref === 'system' ? (systemDark ? 'dark' : 'light') : pref;
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return theme;
}
