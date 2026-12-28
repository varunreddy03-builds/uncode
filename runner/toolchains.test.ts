// Real Docker tests for the compiler & runtime manager (runner/toolchains.ts).
// Detection, version checks and verification probes all run inside real uncode-worker containers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compilerManager, buildToolchains, parseDetect, TOOL_SPECS, TOOLCHAIN_GROUPS } from './toolchains.ts';
import { toolchainProbe } from './runner.ts';

test('compiler manager detects every toolchain path and version and verifies each with a real probe', async () => {
  const report = await compilerManager();
  assert.equal(report.worker.image, 'uncode-worker');
  assert.equal(report.worker.docker, true, report.worker.detail);
  assert.match(report.worker.id ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.ok(!Number.isNaN(Date.parse(report.worker.created ?? '')), 'image build time');
  assert.ok((report.worker.sizeBytes ?? 0) > 500_000_000, 'image size');
  assert.deepEqual(report.groups.map(g => g.id), ['c', 'cpp', 'python', 'java', 'javascript']);
  assert.match(report.policy, /never used/);
  assert.deepEqual(report.tools.map(t => t.id), TOOL_SPECS.map(s => s.id));
  for (const t of report.tools) {
    assert.equal(t.installed, true, `${t.id}: ${t.detail}`);
    assert.equal(t.verified, true, `${t.id}: ${t.detail}`);
    assert.ok(t.version, `${t.id} version`);
    assert.ok(t.path, `${t.id} path`);
    assert.ok(t.paths.length >= 1 && t.paths.every(p => p.path.startsWith('/')), `${t.id} absolute paths`);
    assert.match(t.detail, /Real probe compiled and ran/, `${t.id} detail`);
    assert.ok(t.probe && t.probe.compile && t.probe.run, `${t.id} probe commands`);
    assert.equal(t.probe.expect, 'toolchain-probe 42');
  }
  const byId = Object.fromEntries(report.tools.map(t => [t.id, t]));
  assert.equal(byId.gcc.path, '/usr/bin/gcc');
  assert.match(byId.gcc.version, /gcc \(Ubuntu/);
  assert.equal(byId.clang.path, '/usr/bin/clang');
  assert.match(byId.clang.version, /clang version/);
  assert.equal(byId.gpp.path, '/usr/bin/g++');
  assert.match(byId.gpp.version, /g\+\+ \(Ubuntu/);
  assert.equal(byId.clangpp.path, '/usr/bin/clang++');
  assert.match(byId.clangpp.version, /clang version/);
  assert.equal(byId.python3.path, '/usr/bin/python3');
  assert.match(byId.python3.version, /^Python 3\.\d+/);
  assert.deepEqual(byId.jdk21.paths.map(p => p.path), ['/opt/java/openjdk/bin/javac', '/opt/java/openjdk/bin/java']);
  assert.match(byId.jdk21.version, /21\./);
  assert.deepEqual(byId.jdk25.paths.map(p => p.path), ['/usr/lib/jvm/java-25-openjdk-amd64/bin/javac', '/usr/lib/jvm/java-25-openjdk-amd64/bin/java']);
  assert.match(byId.jdk25.version, /25\./);
  assert.equal(byId.node.path, '/usr/bin/node');
  assert.match(byId.node.version, /^v\d+\./);
  // Alternative toolchains are genuinely different compilers with different versions.
  assert.notEqual(byId.gcc.version, byId.clang.version);
  assert.notEqual(byId.jdk21.version, byId.jdk25.version);
  // The probe for Clang++ really invokes clang++, and JDK 25 really invokes its own javac.
  assert.match(byId.clangpp.probe.compile, /^\/usr\/bin\/clang\+\+ -std=c\+\+17/);
  assert.match(byId.jdk25.probe.compile, /^\/usr\/lib\/jvm\/java-25-openjdk-amd64\/bin\/javac -d \. Probe\.java/);
  assert.match(byId.jdk25.probe.run, /^\/usr\/lib\/jvm\/java-25-openjdk-amd64\/bin\/java -cp \. Probe/);
  assert.equal(TOOLCHAIN_GROUPS.length, 5);
}, { timeout: 180_000 });

test('probe runner reports compile errors, runtime failures and successful runs truthfully', async () => {
  const broken = await toolchainProbe({
    files: [{ name: 'probe.c', content: '#include <stdio.h>\nint main(void) { return missing_symbol; }\n' }],
    compile: ['gcc', '-std=c11', 'probe.c', '-o', 'a.out'],
    run: ['./a.out'],
  });
  assert.equal(broken.ok, false);
  assert.equal(broken.stage, 'compile');
  assert.match(broken.stderr, /missing_symbol/);

  const crashed = await toolchainProbe({
    files: [{ name: 'probe.c', content: '#include <stdio.h>\nint main(void) { printf("partial\\n"); return 3; }\n' }],
    compile: ['gcc', '-std=c11', 'probe.c', '-o', 'a.out'],
    run: ['./a.out'],
  });
  assert.equal(crashed.ok, false);
  assert.equal(crashed.stage, 'run');
  assert.equal(crashed.exitCode, 3);
  assert.match(crashed.stdout, /partial/);

  const missingBinary = await toolchainProbe({
    files: [{ name: 'probe.cs', content: 'x' }],
    compile: ['/opt/does-not-exist/bin/compiler', 'probe.cs'],
    run: [],
  });
  assert.equal(missingBinary.ok, false);
  assert.equal(missingBinary.stage, 'compile');
}, { timeout: 60_000 });

test('missing toolchains are reported with install instructions and never silently installed or probed', async () => {
  const detect = parseDetect([
    'BIN\tgcc\t/usr/bin/gcc', 'BIN\tg++\tMISSING', 'BIN\tclang\t/usr/bin/clang', 'BIN\tclang++\tMISSING',
    'BIN\tpython3\t/usr/bin/python3', 'BIN\tjava\tMISSING', 'BIN\tjavac\tMISSING', 'BIN\tjdk25-java\tMISSING', 'BIN\tjdk25-javac\tMISSING',
    'BIN\tnode\t/usr/bin/node',
    'VER\tgcc\tgcc (Ubuntu 15.2.0-1ubuntu1) 15.2.0', 'VER\tg++\tsh: 1: g++: not found', 'VER\tclang\tclang version 21.1.8',
    'VER\tpython3\tPython 3.14.4', 'VER\tnode\tv22.22.1', 'garbage line', '',
  ].join('\n'));
  const calls: { compile: string[]; run: string[] }[] = [];
  const tools = await buildToolchains(detect, async req => {
    calls.push({ compile: req.compile, run: req.run });
    return { ok: true, stage: 'run', stdout: 'toolchain-probe 42\n', stderr: '', exitCode: 0 };
  });
  const byId = Object.fromEntries(tools.map(t => [t.id, t]));
  assert.equal(byId.gcc.installed, true);
  assert.equal(byId.gcc.verified, true);
  assert.equal(byId.gcc.version, 'gcc (Ubuntu 15.2.0-1ubuntu1) 15.2.0');
  assert.equal(calls[0].compile[0], '/usr/bin/gcc', 'probe uses the detected absolute path');
  assert.equal(byId.clang.verified, true);
  assert.equal(byId.python3.verified, true);
  assert.equal(byId.node.verified, true);
  assert.equal(calls.length, 4, 'only installed tools are probed');
  for (const id of ['gpp', 'clangpp', 'jdk21', 'jdk25']) {
    const t = byId[id];
    assert.equal(t.installed, false, id);
    assert.equal(t.verified, false, id);
    assert.equal(t.version, null, id);
    assert.equal(t.path, null, id);
    assert.match(t.detail, /Not found in the worker image/, id);
    assert.match(t.install, /runner\/Dockerfile/, id);
    assert.match(t.install, /docker build -t uncode-worker runner/, id);
    assert.match(t.install, /does not install software automatically/, id);
  }
  // A tool whose probe prints the wrong output is installed but not verified.
  const wrong = await buildToolchains(parseDetect('BIN\tnode\t/usr/bin/node\nVER\tnode\tv22.0.0'), async () => ({ ok: true, stage: 'run', stdout: 'something else\n', stderr: '', exitCode: 0 }));
  const node = wrong.find(t => t.id === 'node')!;
  assert.equal(node.installed, true);
  assert.equal(node.verified, false);
  assert.match(node.detail, /unexpected output/);
  // When the detection container cannot run, every tool explains the worker error.
  const down = await buildToolchains({}, async () => { throw new Error('probe must not be called'); }, { workerError: 'Docker is not available: spawn docker ENOENT' });
  assert.equal(down.length, TOOL_SPECS.length);
  for (const t of down) {
    assert.equal(t.installed, false);
    assert.equal(t.verified, false);
    assert.match(t.detail, /Docker is not available/);
    assert.match(t.install, /Start Docker/);
  }
});
