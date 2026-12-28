// Real Docker tests for the isolated project terminal (runner/shell.ts + runner/ptybroker.py).
// Every test drives a genuine bash PTY inside an uncode-worker container; nothing is mocked.
import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

process.env.UNCODE_DB = ':memory:';
const { projects } = await import('./projects.ts');
const { shell, SHELL_COMMANDS, SHELL_UNAVAILABLE, SHELL_NETWORK_BLOCKED, SHELL_LIMITS, stopAllShells } = await import('./shell.ts');

const exec = promisify(execFile);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '').replace(/\x1b[=>]/g, '');

// Safety net: a failed test must not leak a container or a session slot into the next test.
async function cleanupShells() {
  stopAllShells();
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    try {
      const { stdout } = await exec('docker', ['ps', '-aq', '--filter', 'label=uncode.role=shell']);
      if (!stdout.trim()) break;
    } catch { break; }
    await sleep(150);
  }
  await sleep(150);
}
afterEach(cleanupShells);
after(cleanupShells);

function newProject(files?: Record<string, string>) {
  const [code, out] = projects('create', files ? { name: 'Shell Test', language: 'c', files } : { name: 'Shell Test', language: 'c' });
  assert.equal(code, 200, JSON.stringify(out));
  return (out as any).id as string;
}

async function startShell(projectId: string, extra: Record<string, unknown> = {}) {
  const [code, out] = await shell('start', { projectId, ...extra }) as [number, any];
  assert.equal(code, 200, `start: ${JSON.stringify(out)}`);
  return out.session as { id: string; cwd: string; pid: number | null; tty: string | null; cols: number; rows: number; status: string; name: string };
}

type Polled = { text: string; events: any[]; session: any };
async function makePoller(id: string) {
  let after = 0;
  const state: Polled = { text: '', events: [], session: null };
  async function poll() {
    const [code, out] = await shell('poll', { id, after }) as [number, any];
    assert.equal(code, 200, `poll: ${JSON.stringify(out)}`);
    if (out.events.length) { after += out.events.length; state.events.push(...out.events); for (const e of out.events) if (e.kind === 'output') state.text += e.text; }
    state.session = out.session;
    return state;
  }
  async function waitFor(pred: (plain: string, raw: string, s: Polled) => boolean, timeoutMs = 30000, label = 'condition') {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      await poll();
      if (pred(stripAnsi(state.text), state.text, state)) return state;
      if (state.session?.status === 'exited') { await poll(); return state; }
      await sleep(100);
    }
    throw new Error(`timed out waiting for ${label}; output so far: ${JSON.stringify(stripAnsi(state.text).slice(-400))}`);
  }
  return { state, poll, waitFor };
}

async function type(id: string, data: string) {
  const [code, out] = await shell('input', { id, data }) as [number, any];
  assert.equal(code, 200, `input: ${JSON.stringify(out)}`);
}

async function containersFor(id: string) {
  try {
    const { stdout } = await exec('docker', ['ps', '-aq', '--filter', `label=uncode.session=${id}`]);
    return stdout.trim().split(/\s+/).filter(Boolean);
  } catch { return []; }
}

async function waitNoContainer(id: string, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!(await containersFor(id)).length) return true;
    await sleep(200);
  }
  return false;
}

async function waitExit(p: Awaited<ReturnType<typeof makePoller>>, ms = 20000) {
  await p.waitFor((_pl, _raw, s) => s.session?.status === 'exited', ms, 'session exit');
  await p.poll();
  return p.state.events.find(e => e.kind === 'exit');
}

test('shell info documents the exact commands available and matches the worker image', async () => {
  const [code, info] = await shell('info', {}) as [number, any];
  assert.equal(code, 200);
  assert.match(info.environment, /Docker container/);
  assert.equal(info.image, 'uncode-worker');
  for (const group of Object.values(SHELL_COMMANDS) as string[][]) assert.ok(group.length > 0);
  const listed = Object.values(SHELL_COMMANDS).flat() as string[];
  assert.deepEqual(listed.filter((c, i) => listed.indexOf(c) !== i), [], 'no duplicates in documented commands');
  assert.equal(listed.length > 60, true);
  const probe = async (names: string[]) => {
    const script = `for c in ${names.join(' ')}; do if command -v "$c" >/dev/null 2>&1; then echo "YES $c"; else echo "NO $c"; fi; done`;
    const { stdout } = await exec('docker', ['run', '--rm', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65534:65534', 'uncode-worker', 'sh', '-c', script]);
    return new Map(stdout.trim().split('\n').map(l => l.split(' ')).map(([yn, name]) => [name, yn === 'YES']));
  };
  const present = await probe(listed);
  for (const c of listed) assert.equal(present.get(c), true, `documented command ${c} is missing from the worker image`);
  const absent = await probe([...SHELL_UNAVAILABLE, ...SHELL_NETWORK_BLOCKED]);
  for (const c of SHELL_UNAVAILABLE) assert.equal(absent.get(c), false, `command ${c} listed as unavailable is actually installed`);
  for (const c of SHELL_NETWORK_BLOCKED) assert.equal(absent.get(c), true, `network-blocked tool ${c} should be installed but unusable`);
  assert.equal(info.limitsValues.maxSessions, SHELL_LIMITS.maxSessions);
});

test('a session is a real isolated bash on a PTY in a copy of the project workspace', async () => {
  const projectId = newProject({ 'main.c': '#include <stdio.h>\nint main(void){return 0;}\n', 'lib/util.h': 'int u(void);\n' });
  const s = await startShell(projectId);
  const p = await makePoller(s.id);
  await p.waitFor(pl => /\/w \$ /.test(pl), 20000, 'first prompt');
  assert.equal(s.status, 'running');
  await type(s.id, 'pwd; id -u; whoami; echo TERM=$TERM; ls; ls lib\n');
  await p.waitFor(pl => pl.includes('main.c') && pl.includes('util.h') && pl.includes('nobody') && pl.includes('TERM=xterm-256color') && pl.includes('65534') && /\/w\r?\n/.test(pl), 15000, 'shell identity output');
  const out = stripAnsi(p.state.text);
  assert.match(out, /\/w\r?\n/);
  assert.match(out, /65534/);
  assert.match(out, /nobody/);
  assert.match(out, /TERM=xterm-256color/);
  assert.match(out, /main\.c/);
  await p.poll();
  assert.equal(p.state.session.cwd, '/w');
  assert.equal(typeof p.state.session.pid, 'number');
  assert.match(p.state.session.tty, /^\/dev\/pts\/\d+$/);
  // The container is labelled and really running.
  assert.equal((await containersFor(s.id)).length, 1);
  const { stdout: inspect } = await exec('docker', ['inspect', '--format', '{{.Name}} {{.Config.User}} {{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.HostConfig.Memory}} {{.HostConfig.NanoCpus}} {{.HostConfig.PidsLimit}} {{.HostConfig.CapDrop}}', s.name]);
  assert.match(inspect, new RegExp(`^/${s.name} 65534:65534 none true ${512 * 1024 * 1024} 1000000000 64 \\[ALL\\]`));
  await type(s.id, 'exit\n');
  await waitExit(p);
});

test('working directory and exported environment variables persist across commands', async () => {
  const s = await startShell(newProject());
  const p = await makePoller(s.id);
  await p.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt');
  await type(s.id, 'mkdir -p sub/deep && cd sub/deep && export UNCODE_VAR=bar42\n');
  await p.waitFor((_pl, _raw, st) => st.session?.cwd === '/w/sub/deep', 10000, 'cwd event');
  await type(s.id, 'pwd; echo value=$UNCODE_VAR; cd ..; pwd\n');
  await p.waitFor(pl => /\/w\/sub\/deep\r?\n/.test(pl) && pl.includes('value=bar42') && /\/w\/sub\r?\n/.test(pl) && /\/w\/sub \$ /.test(pl), 10000, 'persisted state');
  await p.poll();
  assert.equal(p.state.session.cwd, '/w/sub');
  await type(s.id, 'exit\n');
  await waitExit(p);
});

test('stdout and stderr reach the terminal and the shell reports its exit code', async () => {
  const s = await startShell(newProject());
  const p = await makePoller(s.id);
  await p.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt');
  await type(s.id, 'echo out_marker_1; echo err_marker_2 >&2; false; echo rc=$?\n');
  await p.waitFor(pl => pl.includes('out_marker_1') && pl.includes('err_marker_2') && pl.includes('rc=1'), 10000, 'command output');
  await type(s.id, 'exit 5\n');
  const exit = await waitExit(p);
  assert.equal(exit.code, 5);
  assert.equal(exit.reason, 'exited');
  assert.equal(stripAnsi(p.state.text).includes('rc=1'), true);
  assert.equal(await waitNoContainer(s.id), true, 'container removed after exit');
});

test('interactive programs can read stdin from the terminal', async () => {
  const s = await startShell(newProject());
  const p = await makePoller(s.id);
  await p.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt');
  await type(s.id, 'read -p "Name: " X; echo "Hello $X"\n');
  await p.waitFor(pl => pl.includes('Name: '), 10000, 'read prompt');
  await type(s.id, 'Ada\n');
  await p.waitFor(pl => pl.includes('Hello Ada'), 10000, 'interactive answer');
  await type(s.id, 'python3 -q\n');
  await p.waitFor(pl => pl.includes('>>> '), 25000, 'python prompt');
  await type(s.id, 'print(6 * 7)\n');
  await p.waitFor(pl => /(?:^|[\r\n])42\r?\n/.test(pl), 15000, 'python output');
  await type(s.id, 'exit()\n');
  await p.waitFor(pl => /\/w \$ /.test(pl.slice(pl.lastIndexOf('exit()'))), 10000, 'back at shell prompt');
  await type(s.id, 'exit\n');
  await waitExit(p);
});

test('resizing the terminal safely updates the container PTY size', async () => {
  const s = await startShell(newProject());
  const p = await makePoller(s.id);
  await p.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt');
  let [code, r] = await shell('resize', { id: s.id, cols: 9999, rows: 9999 }) as [number, any];
  assert.equal(code, 200);
  assert.deepEqual(r, { cols: 300, rows: 120 });
  await type(s.id, 'stty size\n');
  await p.waitFor(pl => /120 300\r?\n/.test(pl), 10000, 'clamped size');
  [code, r] = await shell('resize', { id: s.id, cols: 132, rows: 40 }) as [number, any];
  assert.equal(code, 200);
  assert.deepEqual(r, { cols: 132, rows: 40 });
  await type(s.id, 'stty size\n');
  await p.waitFor(pl => /40 132\r?\n/.test(pl), 10000, 'new size');
  await p.poll();
  assert.equal(p.state.session.cols, 132);
  assert.equal(p.state.session.rows, 40);
  assert.equal((await shell('resize', { id: s.id, cols: '80', rows: 24 }))[0], 400);
  await type(s.id, 'exit\n');
  await waitExit(p);
});

test('Ctrl+C interrupts the foreground command and the shell keeps running', async () => {
  const s = await startShell(newProject());
  const p = await makePoller(s.id);
  await p.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt');
  await type(s.id, 'sleep 30; echo "should""_not_print"\n');
  await sleep(1200);
  await type(s.id, '\x03');
  await p.waitFor(pl => pl.includes('^C') && /\/w \$ /.test(pl.slice(pl.lastIndexOf('^C'))), 8000, 'prompt after Ctrl+C');
  assert.equal(p.state.text.includes('should_not_print'), false);
  await type(s.id, 'echo alive_after_int\n');
  await p.waitFor(pl => /(?:^|[\r\n])alive_after_int\r?\n/.test(pl), 8000, 'shell alive');
  const interruptsBefore = (stripAnsi(p.state.text).match(/\^C/g) || []).length;
  const [sigCode] = await shell('signal', { id: s.id, signal: 'INT' }) as [number, any];
  assert.equal(sigCode, 200);
  // SIGINT through the broker interrupts the shell line; wait for the new prompt before typing again.
  await p.waitFor(pl => (pl.match(/\^C/g) || []).length > interruptsBefore && /\/w \$ /.test(pl.slice(pl.lastIndexOf('^C') + 2)), 10000, 'prompt after signal');
  await type(s.id, 'echo still_here\n');
  await p.waitFor(pl => /(?:^|[\r\n])still_here\r?\n/.test(pl), 8000, 'shell alive after signal');
  await type(s.id, 'exit\n');
  await waitExit(p);
});

test('stopping a session kills the container, frees the slot and rejects further input', async () => {
  const s = await startShell(newProject());
  const p = await makePoller(s.id);
  await p.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt');
  await type(s.id, 'sleep 25\n');
  await sleep(500);
  const [code, out] = await shell('stop', { id: s.id }) as [number, any];
  assert.equal(code, 200);
  const exit = await waitExit(p, 15000);
  assert.equal(exit.reason, 'stopped');
  assert.equal(await waitNoContainer(s.id), true, 'container removed after stop');
  assert.equal((await shell('input', { id: s.id, data: 'x' }))[0], 400);
  assert.equal((await shell('resize', { id: s.id, cols: 80, rows: 24 }))[0], 400);
  assert.equal((await shell('signal', { id: s.id, signal: 'INT' }))[0], 400);
});

test('idle timeout and maximum session duration end sessions with their own reasons', async () => {
  const projectId = newProject();
  const idle = await startShell(projectId, { idleSeconds: 5, maxSeconds: 60 });
  const pi = await makePoller(idle.id);
  await pi.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt');
  const ei = await waitExit(pi, 15000);
  assert.equal(ei.reason, 'idle');
  assert.equal(await waitNoContainer(idle.id), true);

  const max = await startShell(projectId, { idleSeconds: 10, maxSeconds: 10 });
  const pm = await makePoller(max.id);
  await pm.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt');
  // Keep the session active so the idle timer cannot fire first.
  const keep = setInterval(() => { shell('poll', { id: max.id, after: 0 }).catch(() => {}); }, 1000);
  const em = await waitExit(pm, 20000);
  clearInterval(keep);
  assert.equal(em.reason, 'timeout');
  assert.equal(await waitNoContainer(max.id), true);
});

test('a flooding command is stopped at the output limit', async () => {
  const s = await startShell(newProject());
  const p = await makePoller(s.id);
  await p.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt');
  await type(s.id, 'yes uncode_flood\n');
  const exit = await waitExit(p, 25000);
  assert.equal(exit.reason, 'output_limit');
  const output = p.state.events.filter(e => e.kind === 'output').reduce((n, e) => n + e.text.length, 0);
  assert.equal(output <= SHELL_LIMITS.maxOutputBytes, true, `output ${output} exceeds limit`);
  assert.equal(output >= SHELL_LIMITS.maxOutputBytes - 200_000, true, `output ${output} should be near the limit`);
  assert.equal(await waitNoContainer(s.id), true);
});

test('session cap and request validation reject bad input without starting anything', async () => {
  const projectId = newProject();
  assert.equal((await shell('start', {}))[0], 400);
  assert.equal((await shell('start', { projectId: '../etc' }))[0], 400);
  const missing = await shell('start', { projectId: '00000000-0000-0000-0000-000000000000' }) as [number, any];
  assert.equal(missing[0], 404);
  assert.match((await shell('start', { projectId, idleSeconds: 2 }) as [number, any])[1].error, /Idle timeout must be 5 to 3600 seconds/);
  assert.match((await shell('start', { projectId, maxSeconds: 5 }) as [number, any])[1].error, /Session limit must be 10 to 3600 seconds/);
  assert.equal((await shell('start', { projectId, cols: 'wide' }))[0], 400);
  assert.equal((await shell('poll', { id: 'nope' }))[0], 404);
  assert.equal((await shell('bogus', { id: 'nope' }))[0], 404);

  const sessions = [];
  for (let i = 0; i < SHELL_LIMITS.maxSessions; i++) sessions.push(await startShell(projectId, { cols: 80, rows: 24 }));
  try {
    const fifth = await shell('start', { projectId }) as [number, any];
    assert.equal(fifth[0], 429);
    assert.match(fifth[1].error, /Too many terminal sessions/);
    const id = sessions[0].id;
    assert.equal((await shell('input', { id, data: 'x'.repeat(SHELL_LIMITS.maxInputChunk + 1) }))[0], 400);
    assert.equal((await shell('input', { id, data: 42 }))[0], 400);
    assert.equal((await shell('signal', { id, signal: 'KILL' }))[0], 400);
    assert.equal((await shell('signal', { id, signal: 'HUP' }))[0], 400);
  } finally {
    for (const s of sessions) await shell('stop', { id: s.id });
    for (const s of sessions) assert.equal(await waitNoContainer(s.id), true);
  }
});

test('isolation: no network, read-only root, no docker socket, no host files or credentials, isolated env', async () => {
  const s = await startShell(newProject());
  const p = await makePoller(s.id);
  await p.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt');
  await type(s.id, "echo \"NET=$(ls /sys/class/net | tr \"\\n\" ,)\"; touch /etc/uncode_probe 2>&1 || echo ROOT_READONLY; ls /var/run/docker.sock 2>&1 || echo NO_DOCKER_SOCK; sudo -n true 2>&1 | head -1 || true; echo HOSTENV=$(env | grep -Eci 'userprofile|appdata|^TEMP=|C:\\\\' || true); env | cut -d= -f1 | sort | tr \"\\n\" \" \"\n");
  await p.waitFor(pl => pl.includes('NET=lo,') && pl.includes('ROOT_READONLY') && pl.includes('NO_DOCKER_SOCK') && pl.includes('HOSTENV=0') && pl.includes('TERM'), 15000, 'isolation probes');
  const out = stripAnsi(p.state.text);
  assert.match(out, /NET=lo,\r?\n/, 'only the loopback interface exists');
  assert.match(out, /ROOT_READONLY/);
  assert.match(out, /NO_DOCKER_SOCK/);
  assert.match(out, /HOSTENV=0/);
  const envOut = out.slice(out.indexOf('NET=lo,'));
  assert.equal(/C:\\|USERPROFILE|APPDATA|VARUN/i.test(envOut), false, 'no host paths or user names in the container environment');
  assert.match(envOut, /HOME LANG PATH PWD SHELL SHLVL TERM _/, 'environment holds only the six variables the broker passes');
  await type(s.id, 'curl -sS --max-time 3 http://example.com >/dev/null 2>&1; echo CURL_RC=$?; rm -f /tmp/x 2>&1; touch /tmp/x && echo TMP_WRITABLE\n');
  await p.waitFor(pl => /CURL_RC=[1-9]/.test(pl) && pl.includes('TMP_WRITABLE'), 15000, 'network blocked and /tmp writable');
  await type(s.id, 'exit\n');
  await waitExit(p);
});

test('the workspace is a private copy: shell edits never touch the saved project', async () => {
  const projectId = newProject({ 'main.c': 'int main(void){return 0;}\n' });
  const s = await startShell(projectId);
  const p = await makePoller(s.id);
  await p.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt');
  await type(s.id, 'echo hacked > main.c && echo new > note.txt && cat note.txt && echo "WRITE""_DONE"\n');
  await p.waitFor(pl => pl.includes('WRITE_DONE'), 10000, 'workspace writes succeed');
  assert.match(stripAnsi(p.state.text), /(?:^|[\r\n])new\r?\n/, 'note.txt content echoed by cat');
  await type(s.id, 'exit\n');
  await waitExit(p);
  const [, proj] = projects('open', { id: projectId }) as [number, any];
  assert.equal(proj.files['main.c'], 'int main(void){return 0;}\n');
  assert.equal('note.txt' in proj.files, false);
  // A fresh session sees the saved project content, not the previous session's copy.
  const s2 = await startShell(projectId);
  const p2 = await makePoller(s2.id);
  await p2.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt');
  await type(s2.id, 'cat main.c; ls\n');
  await p2.waitFor(pl => pl.includes('int main(void){return 0;}'), 10000, 'pristine workspace');
  assert.equal(stripAnsi(p2.state.text).includes('note.txt'), false);
  await type(s2.id, 'exit\n');
  await waitExit(p2);
});

test('multiple concurrent sessions are independent and are all cleaned up', async () => {
  const projectId = newProject({ 'main.c': 'int main(void){return 0;}\n' });
  const a = await startShell(projectId), b = await startShell(projectId);
  const pa = await makePoller(a.id), pb = await makePoller(b.id);
  await pa.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt a');
  await pb.waitFor(pl => /\/w \$ /.test(pl), 20000, 'prompt b');
  assert.notEqual(a.name, b.name);
  await type(a.id, 'mkdir sub && cd sub && export WHO=session_a\n');
  await pa.waitFor((_pl, _raw, st) => st.session?.cwd === '/w/sub', 10000, 'cwd a');
  await type(b.id, 'pwd; echo who=$WHO\n');
  await pb.waitFor(pl => /\/w\r?\n/.test(pl) && pl.includes('who=') && !pl.includes('session_a'), 10000, 'independent b');
  await pb.poll();
  assert.equal(pb.state.session.cwd, '/w');
  await type(a.id, 'echo who=$WHO\n');
  await pa.waitFor(pl => pl.includes('who=session_a'), 10000, 'own env a');
  await type(a.id, 'exit\n'); await type(b.id, 'exit\n');
  await waitExit(pa); await waitExit(pb);
  stopAllShells();
});
