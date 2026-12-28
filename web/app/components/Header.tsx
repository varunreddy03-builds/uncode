'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTheme } from './theme';

const LINKS: [string, string][] = [
  ['/', 'Dashboard'],
  ['/editor', 'Editor'],
  ['/terminal', 'Terminal'],
  ['/workspace', 'Workspace'],
  ['/debug', 'Debugger'],
  ['/compilers', 'Compilers'],
];

export default function Header() {
  const pathname = usePathname();
  const { dark, toggle } = useTheme();
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-200 bg-white px-4 py-2 dark:border-slate-800 dark:bg-slate-900">
      <Link href="/" className="flex items-center gap-2 text-lg font-bold tracking-tight text-slate-900 dark:text-white" aria-label="UNCODE dashboard">
        <span aria-hidden className="inline-flex h-6 w-6 items-center justify-center rounded bg-sky-600 font-mono text-sm text-white">{'</>'}</span>
        UNCODE
      </Link>
      <nav aria-label="Main" className="flex flex-wrap items-center gap-1 text-sm">
        {LINKS.map(([href, label]) => {
          const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
          return (
            <Link key={href} href={href} aria-current={active ? 'page' : undefined}
              className={`rounded-md px-3 py-1.5 font-medium transition-colors ${active
                ? 'bg-sky-600/10 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'}`}>
              {label}
            </Link>
          );
        })}
      </nav>
      <button type="button" onClick={toggle} aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
        className="ml-auto rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">
        {dark ? 'Light' : 'Dark'}
      </button>
    </header>
  );
}
