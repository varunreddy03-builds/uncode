import { existsSync, mkdirSync, readdirSync, statSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const APP_ROOT = join(import.meta.dirname, '..');
export const TOOLS_DIR = join(APP_ROOT, 'tools');

export type Lang = 'c' | 'python' | 'java' | 'javascript';
export const LANGS: Lang[] = ['c', 'python', 'java', 'javascript'];
export const isLang = (v: unknown): v is Lang => typeof v === 'string' && (LANGS as string[]).includes(v);

const win = process.platform === 'win32';

export const paths = {
  python: join(TOOLS_DIR, 'python', win ? 'python.exe' : 'bin/python3'),
  java: join(TOOLS_DIR, 'jdk', 'bin', win ? 'java.exe' : 'java'),
  javac: join(TOOLS_DIR, 'jdk', 'bin', win ? 'javac.exe' : 'javac'),
  gcc: join(TOOLS_DIR, 'mingw64', 'bin', win ? 'gcc.exe' : 'gcc'),
  gdb: join(TOOLS_DIR, 'mingw64', 'bin', win ? 'gdb.exe' : 'gdb'),
  javaDbg: join(TOOLS_DIR, 'jdbg'),
  drivers: join(import.meta.dirname, 'drivers'),
  node: process.execPath,
};

export const entryFile: Record<Lang, string> = {
  c: 'main.c',
  python: 'main.py',
  java: 'Main.java',
  javascript: 'main.js',
};

export const mainClass = 'Main';

export const EXAMPLE: Record<Lang, string> = {
  c: `#include <stdio.h>

int main(void) {
    int a = 5, b;
    printf("Enter a number: ");
    scanf("%d", &b);
    int sum = a + b;
    printf("sum = %d\\n", sum);
    return 0;
}
`,
  python: `a = 5
b = int(input("Enter a number: "))
total = a + b
print(f"sum = {total}")
`,
  java: `import java.util.Scanner;

public class Main {
    public static void main(String[] args) {
        int a = 5;
        System.out.print("Enter a number: ");
        Scanner sc = new Scanner(System.in);
        int b = sc.nextInt();
        int sum = a + b;
        System.out.println("sum = " + sum);
    }
}
`,
  javascript: `const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.question('Enter a number: ', (answer) => {
  const a = 5;
  const b = Number(answer);
  const sum = a + b;
  console.log('sum = ' + sum);
  rl.close();
});
`,
};

// Child environment with the bundled toolchains first on PATH. GDB embeds Python 3.9 and needs
// PYTHONHOME pointing at the MinGW prefix; the bundled Python 3.12 must not inherit it.
export function childEnv(options: { gdb?: boolean } = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PYTHONHOME;
  delete env.PYTHONPATH;
  delete env.PYTHONSTARTUP;
  const pathKey = Object.keys(env).find(k => /^path$/i.test(k)) ?? 'PATH';
  const prepend = [join(TOOLS_DIR, 'mingw64', 'bin'), join(TOOLS_DIR, 'jdk', 'bin'), dirname(paths.python)];
  env[pathKey] = prepend.join(process.platform === 'win32' ? ';' : ':') + (env[pathKey] ? (process.platform === 'win32' ? ';' : ':') + env[pathKey] : '');
  if (options.gdb) env.PYTHONHOME = join(TOOLS_DIR, 'mingw64');
  return env;
}

export type ToolInfo = { id: Lang; label: string; available: boolean; version: string; detail: string };

let cached: { checkedAt: string; tools: ToolInfo[] } | null = null;

function versionOf(bin: string, args: string[], pattern?: RegExp): string {
  try {
    const out = execFileSync(bin, args, { env: childEnv(), timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString();
    const line = (pattern ? out.split(/\r?\n/).find(l => pattern.test(l)) : out.split(/\r?\n/)[0]) ?? '';
    return line.trim();
  } catch (e: any) {
    const out = String(e?.stdout ?? '') + String(e?.stderr ?? '');
    return out.split(/\r?\n/).map(l => l.trim()).find(Boolean) ?? '';
  }
}

export function ensureJavaDbg(): { ok: boolean; detail: string } {
  const cls = join(paths.javaDbg, 'JavaDbg.class');
  if (existsSync(cls)) return { ok: true, detail: 'Java debugger compiled' };
  if (!existsSync(paths.javac)) return { ok: false, detail: 'Bundled javac was not found in tools/jdk' };
  try {
    mkdirSync(paths.javaDbg, { recursive: true });
    execFileSync(paths.javac, ['-d', paths.javaDbg, join(paths.drivers, 'JavaDbg.java')], { env: childEnv(), timeout: 60_000, windowsHide: true });
    return existsSync(cls) ? { ok: true, detail: 'Compiled the Java debugger with the bundled javac' } : { ok: false, detail: 'javac finished but JavaDbg.class is missing' };
  } catch (e: any) {
    return { ok: false, detail: String(e?.stderr || e?.message || e).slice(0, 300) };
  }
}

export function toolStatus(): { checkedAt: string; tools: ToolInfo[] } {
  if (cached) return cached;
  const tools: ToolInfo[] = [];
  const make = (id: Lang, label: string, bin: string, args: string[], extra = ''): ToolInfo => {
    const available = existsSync(bin);
    return { id, label, available, version: available ? versionOf(bin, args) : '', detail: available ? extra : `Missing binary: ${bin}` };
  };
  tools.push(make('c', 'C', paths.gcc, ['--version']));
  tools.push(make('python', 'Python', paths.python, ['--version']));
  const jdi = ensureJavaDbg();
  const java = make('java', 'Java', paths.javac, ['-version']);
  if (java.available && !jdi.ok) { java.available = false; java.detail = jdi.detail; }
  tools.push(java);
  tools.push(make('javascript', 'JavaScript', paths.node, ['--version']));
  cached = { checkedAt: new Date().toISOString(), tools };
  return cached;
}

export function cleanupOldTemp() {
  try {
    for (const name of readdirSync(tmpdir())) {
      if (!/^uncode-(?:run|dbg)-/.test(name)) continue;
      const full = join(tmpdir(), name);
      try {
        const st = statSync(full);
        if (Date.now() - st.mtimeMs > 3_600_000) rmSync(full, { recursive: true, force: true });
      } catch {}
    }
  } catch {}
}
