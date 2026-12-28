export type CompileOptions = { standard?: string; optimization?: string; warnings?: string };
export type OptionSpec = { standards: string[]; optimizations: string[]; warnings: string[] };

/** Compiler flags a project may select. Empty lists mean the language has no such option. */
export const OPTION_SPECS: Record<string, OptionSpec> = {
  c: { standards: ['c11', 'c17'], optimizations: ['O0', 'O1', 'O2'], warnings: ['default', 'extra', 'none'] },
  cpp: { standards: ['c++17', 'c++20'], optimizations: ['O0', 'O1', 'O2'], warnings: ['default', 'extra', 'none'] },
  java: { standards: [], optimizations: [], warnings: ['default', 'all'] },
  python: { standards: [], optimizations: [], warnings: [] },
  javascript: { standards: [], optimizations: [], warnings: [] },
};

export type Checked = { options: CompileOptions; error?: undefined } | { error: string; options?: undefined };

/** Validates compiler options against the language's whitelist and drops empty values (meaning "toolchain default"). */
export function checkOptions(language: string, raw: unknown): Checked {
  const spec = OPTION_SPECS[language];
  if (!spec) return { error: 'Unsupported language' };
  if (raw === undefined || raw === null) return { options: {} };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Invalid compiler options' };
  const out: CompileOptions = {};
  for (const key of Object.keys(raw)) {
    if (key !== 'standard' && key !== 'optimization' && key !== 'warnings') return { error: 'Unknown compiler option' };
    const v = (raw as Record<string, unknown>)[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') return { error: 'Invalid compiler option value' };
    const val = v.trim();
    if (!val) continue;
    const allowed = key === 'standard' ? spec.standards : key === 'optimization' ? spec.optimizations : spec.warnings;
    if (!allowed.includes(val)) return { error: `Unsupported ${key} "${val}" for ${language}` };
    out[key] = val;
  }
  return { options: out };
}

/** Warning flags shared by compile/run and the debug build. Unknown/empty warnings mean the default (-Wall for C/C++). */
export function warningFlags(language: string, warnings?: string): string[] {
  if (language === 'c' || language === 'cpp') {
    return warnings === 'none' ? ['-w'] : warnings === 'extra' ? ['-Wall', '-Wextra'] : ['-Wall'];
  }
  if (language === 'java') return warnings === 'all' ? ['-Xlint:all'] : [];
  return [];
}

// Add a language here, install its toolchain in the Dockerfile and add cases to runner.test.ts.
type Plugin = { ext: string; compile?: (sources: string[], entry: string, options: CompileOptions) => string[]; run: (entry: string) => string[] };
export const languages: Record<string, Plugin> = {
  c: {
    ext: '.c',
    compile: (s, _entry, o) => ['gcc', ...(o.standard ? [`-std=${o.standard}`] : []), `-${o.optimization ?? 'O0'}`, ...warningFlags('c', o.warnings), ...s, '-o', 'a.out', '-lm'],
    run: () => ['./a.out'],
  },
  cpp: {
    ext: '.cpp',
    compile: (s, _entry, o) => ['g++', `-std=${o.standard ?? 'c++17'}`, `-${o.optimization ?? 'O0'}`, ...warningFlags('cpp', o.warnings), ...s, '-o', 'a.out'],
    run: () => ['./a.out'],
  },
  python: {
    ext: '.py',
    compile: (_s, entry) => ['python3', '-B', '-c',
      'import sys, traceback\ntry:\n compile(open(sys.argv[1], "rb").read(), sys.argv[1], "exec")\nexcept SyntaxError as e:\n sys.stderr.write("".join(traceback.format_exception_only(type(e), e))); sys.exit(1)',
      entry],
    run: entry => ['python3', '-B', entry],
  },
  java: {
    ext: '.java',
    compile: (s, _entry, o) => ['javac', '-J-Xmx256m', ...warningFlags('java', o.warnings), '-d', '.', ...s],
    run: entry => ['java', '-Xmx128m', '-cp', '.', entry.split('/').pop()!.slice(0, -5)],
  },
  javascript: { ext: '.js', compile: (_s, entry) => ['node', '--check', entry], run: entry => ['node', '--max-old-space-size=128', entry] },
};
