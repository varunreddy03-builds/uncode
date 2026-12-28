export type Mode = 'exact' | 'trim' | 'ignore';
export function matches(expected: string, actual: string, mode: Mode) {
  const clean = (s: string) => mode === 'exact' ? s
    : mode === 'trim' ? s.replace(/\r/g, '').replace(/[ \t]+$/gm, '').replace(/\n+$/, '')
    : s.trim().split(/\s+/).join(' ');
  return clean(expected) === clean(actual);
}
