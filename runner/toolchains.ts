import { execFile } from 'node:child_process';
import { inspectWorker, toolchainProbe, WORKER_IMAGE } from './runner.ts';

// Compiler and runtime manager. Every toolchain is detected, versioned and verified by
// compiling and running a real probe program inside the uncode-worker Docker image.
// Nothing on the host machine is inspected or executed, and nothing is installed automatically.
export type ProbeFile = { name: string; content: string };
export type ProbeRequest = { files: ProbeFile[]; compile: string[]; run: string[] };
export type ProbeResult = { ok: boolean; stage: 'compile' | 'run'; stdout: string; stderr: string; exitCode?: number | null };
export type ProbeFn = (req: ProbeRequest) => Promise<ProbeResult>;

export type ToolSpec = {
  id: string; group: string; name: string; role: string; kind: 'compiler' | 'runtime';
  bins: string[];
  probe: { files: ProbeFile[]; compile: (b: Record<string, string>) => string[]; run: (b: Record<string, string>) => string[] };
  expect: string;
  provides: string;
};

export type ToolReport = {
  id: string; group: string; name: string; role: string; kind: 'compiler' | 'runtime';
  version: string | null; path: string | null; paths: { name: string; path: string }[];
  installed: boolean; verified: boolean; detail: string; install: string;
  probe: { compile: string; run: string; expect: string } | null;
};

export type WorkerInfo = { image: string; docker: boolean; id: string | null; created: string | null; sizeBytes: number | null; detail: string };

export type ManagerReport = {
  checkedAt: string; worker: WorkerInfo; tools: ToolReport[];
  groups: { id: string; title: string }[];
  policy: string;
};

export const TOOLCHAIN_POLICY = 'All compilers and runtimes are detected, version-checked and verified by compiling and running a probe program inside the uncode-worker Docker image. Compilers installed on this computer are never used, and UNCODE never installs or changes software automatically.';

export const TOOLCHAIN_GROUPS: { id: string; title: string }[] = [
  { id: 'c', title: 'C' },
  { id: 'cpp', title: 'C++' },
  { id: 'python', title: 'Python' },
  { id: 'java', title: 'Java' },
  { id: 'javascript', title: 'JavaScript' },
];

const PROBE_EXPECT = 'toolchain-probe 42';
const C_SOURCE = '#include <stdio.h>\nint main(void) {\n  printf("toolchain-probe %d\\n", 40 + 2);\n  return 0;\n}\n';
const CPP_SOURCE = '#include <iostream>\nint main() {\n  std::cout << "toolchain-probe " << (40 + 2) << "\\n";\n  return 0;\n}\n';
const PY_SOURCE = 'print("toolchain-probe", 40 + 2)\n';
const JAVA_SOURCE = 'public class Probe {\n  public static void main(String[] args) {\n    System.out.println("toolchain-probe " + (40 + 2));\n  }\n}\n';
const JS_SOURCE = 'console.log("toolchain-probe", 40 + 2);\n';

const REBUILD = 'Rebuild the worker image with: docker build -t uncode-worker runner';

export const TOOL_SPECS: ToolSpec[] = [
  {
    id: 'gcc', group: 'c', name: 'GCC', role: 'C compiler (default for C projects)', kind: 'compiler', bins: ['gcc'],
    probe: { files: [{ name: 'probe.c', content: C_SOURCE }], compile: b => [b.gcc, '-std=c11', '-O0', 'probe.c', '-o', 'a.out', '-lm'], run: () => ['./a.out'] },
    expect: PROBE_EXPECT, provides: 'the gcc package (and libc6-dev)',
  },
  {
    id: 'clang', group: 'c', name: 'Clang', role: 'C compiler (alternative)', kind: 'compiler', bins: ['clang'],
    probe: { files: [{ name: 'probe.c', content: C_SOURCE }], compile: b => [b.clang, '-std=c11', '-O0', 'probe.c', '-o', 'a.out', '-lm'], run: () => ['./a.out'] },
    expect: PROBE_EXPECT, provides: 'the clang package',
  },
  {
    id: 'gpp', group: 'cpp', name: 'G++', role: 'C++ compiler (default for C++ projects)', kind: 'compiler', bins: ['g++'],
    probe: { files: [{ name: 'probe.cpp', content: CPP_SOURCE }], compile: b => [b['g++'], '-std=c++17', '-O0', 'probe.cpp', '-o', 'a.out'], run: () => ['./a.out'] },
    expect: PROBE_EXPECT, provides: 'the g++ package',
  },
  {
    id: 'clangpp', group: 'cpp', name: 'Clang++', role: 'C++ compiler (alternative)', kind: 'compiler', bins: ['clang++'],
    probe: { files: [{ name: 'probe.cpp', content: CPP_SOURCE }], compile: b => [b['clang++'], '-std=c++17', '-O0', 'probe.cpp', '-o', 'a.out'], run: () => ['./a.out'] },
    expect: PROBE_EXPECT, provides: 'the clang package (clang++)',
  },
  {
    id: 'python3', group: 'python', name: 'CPython', role: 'Python interpreter', kind: 'runtime', bins: ['python3'],
    probe: {
      files: [{ name: 'probe.py', content: PY_SOURCE }],
      compile: b => [b.python3, '-B', '-c', 'import ast, sys; ast.parse(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1])', 'probe.py'],
      run: b => [b.python3, '-B', 'probe.py'],
    },
    expect: PROBE_EXPECT, provides: 'the python3 package',
  },
  {
    id: 'jdk21', group: 'java', name: 'OpenJDK 21', role: 'Java compiler and runtime (default on PATH)', kind: 'compiler', bins: ['javac', 'java'],
    probe: { files: [{ name: 'Probe.java', content: JAVA_SOURCE }], compile: b => [b.javac, '-d', '.', 'Probe.java'], run: b => [b.java, '-cp', '.', 'Probe'] },
    expect: PROBE_EXPECT, provides: 'the Eclipse Temurin 21 JDK base image (/opt/java/openjdk)',
  },
  {
    id: 'jdk25', group: 'java', name: 'OpenJDK 25', role: 'Java compiler and runtime (second version, not on PATH)', kind: 'compiler', bins: ['jdk25-javac', 'jdk25-java'],
    probe: { files: [{ name: 'Probe.java', content: JAVA_SOURCE }], compile: b => [b['jdk25-javac'], '-d', '.', 'Probe.java'], run: b => [b['jdk25-java'], '-cp', '.', 'Probe'] },
    expect: PROBE_EXPECT, provides: 'the openjdk-25-jdk-headless package (/usr/lib/jvm/java-25-openjdk-amd64)',
  },
  {
    id: 'node', group: 'javascript', name: 'Node.js', role: 'JavaScript runtime', kind: 'runtime', bins: ['node'],
    probe: { files: [{ name: 'probe.js', content: JS_SOURCE }], compile: b => [b.node, '--check', 'probe.js'], run: b => [b.node, 'probe.js'] },
    expect: PROBE_EXPECT, provides: 'the nodejs package',
  },
];

const JDK25 = '/usr/lib/jvm/java-25-openjdk-amd64/bin';
const DETECT_SCRIPT = [
  `for b in gcc g++ clang clang++ python3 java javac node; do printf "BIN\\t%s\\t%s\\n" "$b" "$(command -v "$b" 2>/dev/null || echo MISSING)"; done`,
  `printf "BIN\\tjdk25-java\\t%s\\n" "$(if [ -x ${JDK25}/java ]; then echo ${JDK25}/java; else echo MISSING; fi)"`,
  `printf "BIN\\tjdk25-javac\\t%s\\n" "$(if [ -x ${JDK25}/javac ]; then echo ${JDK25}/javac; else echo MISSING; fi)"`,
  `echo "VER\\tgcc\\t$(gcc --version 2>&1 | head -n 1)"`,
  `echo "VER\\tg++\\t$(g++ --version 2>&1 | head -n 1)"`,
  `echo "VER\\tclang\\t$(clang --version 2>&1 | head -n 1)"`,
  `echo "VER\\tclang++\\t$(clang++ --version 2>&1 | head -n 1)"`,
  `echo "VER\\tpython3\\t$(python3 --version 2>&1 | head -n 1)"`,
  `echo "VER\\tjava\\t$(java -version 2>&1 | head -n 1)"`,
  `echo "VER\\tjavac\\t$(javac -version 2>&1 | head -n 1)"`,
  `echo "VER\\tjdk25-java\\t$([ -x ${JDK25}/java ] && ${JDK25}/java -version 2>&1 | head -n 1)"`,
  `echo "VER\\tjdk25-javac\\t$([ -x ${JDK25}/javac ] && ${JDK25}/javac -version 2>&1 | head -n 1)"`,
  `echo "VER\\tnode\\t$(node --version 2>&1 | head -n 1)"`,
].join('\n');

export type DetectEntry = { path: string | null; version: string | null };
export type DetectMap = Record<string, DetectEntry>;

/** Parse the tab-separated BIN/VER lines printed by DETECT_SCRIPT. Pure function. */
export function parseDetect(stdout: string): DetectMap {
  const out: DetectMap = {};
  const get = (id: string) => (out[id] ??= { path: null, version: null });
  for (const raw of stdout.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const [kind, id, ...rest] = line.split('\t');
    const value = rest.join('\t').trim();
    if (!id) continue;
    if (kind === 'BIN' && value && value !== 'MISSING') get(id).path = value;
    else if (kind === 'VER' && value && !/not found|No such file/i.test(value)) get(id).version = value;
  }
  return out;
}

function installText(spec: ToolSpec, workerDown: boolean): string {
  if (workerDown) return `Start Docker and rebuild the worker image if needed (${REBUILD}). ${spec.name} is provided by ${spec.provides} inside the image; nothing is installed on this computer.`;
  return `${spec.name} is provided by ${spec.provides} in runner/Dockerfile inside the worker image. It was not found in the current image, and UNCODE does not install software automatically. ${REBUILD}`;
}

function firstLine(s: string): string {
  return s.split('\n').map(s => s.trim()).find(Boolean) ?? '';
}

/** Combine detection output with real compile/run probes. Pure apart from the injected probe function. */
export async function buildToolchains(detect: DetectMap, probe: ProbeFn, opts: { workerError?: string } = {}): Promise<ToolReport[]> {
  const reports: ToolReport[] = [];
  for (const spec of TOOL_SPECS) {
    const base = { id: spec.id, group: spec.group, name: spec.name, role: spec.role, kind: spec.kind };
    const resolved: Record<string, string> = {};
    const missing: string[] = [];
    for (const bin of spec.bins) {
      const p = detect[bin]?.path;
      if (p) resolved[bin] = p; else missing.push(bin);
    }
    const paths = spec.bins.filter(b => resolved[b]).map(b => ({ name: b, path: resolved[b] }));
    const version = spec.bins.map(b => detect[b]?.version).find(v => v) ?? null;
    if (opts.workerError) {
      reports.push({ ...base, version: null, path: null, paths: [], installed: false, verified: false,
        detail: `Could not run the detection container: ${opts.workerError}`, install: installText(spec, true), probe: null });
      continue;
    }
    if (missing.length) {
      reports.push({ ...base, version: null, path: null, paths: [], installed: false, verified: false,
        detail: `Not found in the worker image (${missing.join(', ')} missing from PATH and known install locations)`, install: installText(spec, false), probe: null });
      continue;
    }
    const compile = spec.probe.compile(resolved), run = spec.probe.run(resolved);
    let r: ProbeResult;
    try {
      r = await probe({ files: spec.probe.files, compile, run });
    } catch (e) {
      r = { ok: false, stage: 'compile', stdout: '', stderr: String(e) };
    }
    const ok = r.ok && r.stdout.includes(spec.expect);
    let detail: string;
    if (ok) detail = `Real probe compiled and ran in uncode-worker; stdout: ${r.stdout.trim().split('\n')[0].slice(0, 120)}`;
    else if (!r.ok && r.stage === 'compile') detail = `Probe program failed to compile: ${firstLine(r.stderr) || 'compile step did not succeed'}`;
    else if (!r.ok) detail = `Probe compiled but failed at run time (exit ${r.exitCode ?? '?'}): ${firstLine(r.stderr) || 'no error output'}`;
    else detail = `Probe ran but printed unexpected output: ${firstLine(r.stdout) || '(empty)'} (expected "${spec.expect}")`;
    reports.push({ ...base, version: version ?? (ok ? 'version not reported' : null), path: paths[0]?.path ?? null, paths,
      installed: true, verified: ok, detail, install: '', probe: { compile: compile.join(' '), run: run.join(' '), expect: spec.expect } });
  }
  return reports;
}

export async function workerImageInfo(): Promise<WorkerInfo> {
  return new Promise(resolve => {
    execFile('docker', ['image', 'inspect', WORKER_IMAGE, '--format', '{{.Id}}|{{.Created}}|{{.Size}}'], { timeout: 15_000 }, (err, stdout, stderr) => {
      if (err) {
        const msg = firstLine(String(stderr || '')) || (err as any)?.message || 'docker image inspect failed';
        const dockerDown = /not recognized|ENOENT|cannot connect|daemon|pipe/i.test(msg + (err as any)?.message);
        resolve({ image: WORKER_IMAGE, docker: !dockerDown, id: null, created: null, sizeBytes: null,
          detail: dockerDown ? `Docker is not available: ${firstLine((err as any)?.message ?? msg)}` : `Image not found: ${msg}` });
        return;
      }
      const [id, created, size] = String(stdout).trim().split('|');
      resolve({ image: WORKER_IMAGE, docker: true, id: id || null, created: created || null, sizeBytes: size ? Number(size) || null : null, detail: '' });
    });
  });
}

export async function compilerManager(probe: ProbeFn = toolchainProbe): Promise<ManagerReport> {
  const worker = await workerImageInfo();
  const d = await inspectWorker(DETECT_SCRIPT, 20);
  const detect = parseDetect(d.stdout);
  const workerError = Object.keys(detect).length ? undefined : (firstLine(d.stderr) || `worker container exited with status ${d.status}`);
  const tools = await buildToolchains(detect, probe, { workerError });
  return { checkedAt: new Date().toISOString(), worker, tools, groups: TOOLCHAIN_GROUPS, policy: TOOLCHAIN_POLICY };
}
