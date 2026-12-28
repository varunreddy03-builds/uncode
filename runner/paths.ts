// Project paths: relative POSIX paths like "main.c" or "src/util/helper.cpp".
// Every segment starts with a letter/underscore, so ".", "..", "-flags", drive letters, backslashes and
// control characters can never appear. A file path may use up to 5 segments (4 folders + file).
const SEG = '[A-Za-z_][\\w-]{0,40}';
const FILE_RE = new RegExp(`^${SEG}(?:/${SEG}){0,4}\\.(c|h|cpp|hpp|py|java|js|txt)$`);
const DIR_RE = new RegExp(`^${SEG}(?:/${SEG}){0,4}$`);
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export const MAX_PATH = 100;

function reservedSegment(s: string) {
  return RESERVED.test(s.split('.')[0]);
}

export function goodPath(name: unknown): name is string {
  if (typeof name !== 'string' || name.length > MAX_PATH || !FILE_RE.test(name)) return false;
  return !name.split('/').some(seg => reservedSegment(seg));
}

export function goodDir(dir: unknown): dir is string {
  if (typeof dir !== 'string' || dir.length > MAX_PATH || !DIR_RE.test(dir)) return false;
  return !dir.split('/').some(seg => reservedSegment(seg));
}

/** Ancestor folders of a file path ("a/b/c.c" -> ["a", "a/b"]). */
export function parents(file: string): string[] {
  const parts = file.split('/');
  parts.pop();
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}
