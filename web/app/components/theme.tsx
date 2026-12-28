'use client';
import { useCallback, useEffect, useState } from 'react';

export function useTheme() {
  const [dark, setDark] = useState(true);
  useEffect(() => { setDark(document.documentElement.classList.contains('dark')); }, []);
  const toggle = useCallback(() => {
    const next = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', next);
    setDark(next);
    try { localStorage.setItem('uncode-theme', next ? 'dark' : 'light'); } catch {}
  }, []);
  return { dark, toggle };
}
