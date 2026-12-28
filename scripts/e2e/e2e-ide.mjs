// End-to-end UI verification for the minimal UNCODE IDE (headless Chrome + CDP, no npm deps).
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from './cdp.mjs';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = join(tmpdir(), 'uncode-e2e');
const BASE = process.env.UNCODE_URL || 'http://127.0.0.1:3000';
mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`);
}

const profile = join(OUT, 'chrome-profile-ide-v3');
rmSync(profile, { recursive: true, force: true });
const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=9337', '--remote-debugging-address=127.0.0.1',
  `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu',
  '--window-size=1440,900', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  'about:blank',
], { stdio: 'ignore' });

let api;
try {
  api = await connect(9337);
  await api.setViewport(1440, 900);
  const shot = async (name) => { await api.shot(`${OUT}/${name}`); };

  // helpers
  const headerText = () => api.eval(`document.querySelector('header')?.innerText.replace(/\\s+/g, ' ') || ''`);
  const outText = () => api.eval(`document.querySelector('[aria-label="Program output"]')?.innerText || ''`);
  const asideText = () => api.eval(`document.querySelector('aside')?.innerText || ''`);
  const termOut = () => api.eval(`[...document.querySelectorAll('[aria-label="Terminal output"] > span')].map(e => e.textContent).join('')`);
  const termAll = () => api.eval(`document.querySelector('[aria-label="Terminal output"]')?.innerText || ''`);
  const promptTitle = () => api.eval(`document.querySelector('form span[title]')?.getAttribute('title') || ''`);
  const typeInto = async (selector, text) => {
    await api.click(selector);
    await sleep(150);
    await api.send('Input.insertText', { text });
    await sleep(150);
  };
  const linePoint = async (n) => api.eval(`(() => {
    const el = [...document.querySelectorAll('.margin-view-overlays .line-numbers')].find(e => e.textContent.trim() === ${JSON.stringify(String(n))});
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, x2: r.right - 1, w: r.width, h: r.height };
  })()`);
  const clickLine = async (n) => {
    const p = await linePoint(n);
    if (!p) throw new Error('line not found ' + n);
    await api.mouse(p.x, p.y);
    await sleep(250);
    return p;
  };
  const clickBtn = async (selector) => { await api.click(selector); await sleep(200); };
  const setLang = async (lang) => { await api.setInput('select[aria-label="Language"]', lang); await sleep(600); };
  const setStdin = async (v) => { await api.setInput('#stdin', v); await sleep(150); };

  // 1. initial load (fresh profile dir was removed above, so saved work starts empty)
  await api.goto(BASE);
  await api.waitFor(`!!document.querySelector('.monaco-editor .line-numbers') && (document.querySelector('header')?.innerText || '').includes('gcc.exe')`);
  console.log('HEADER:', await headerText());
  check('C selected by default', await api.eval(`document.querySelector('select[aria-label="Language"]').value`) === 'c');
  check('C toolchain + GDB shown', (await headerText()).includes('gcc.exe') && (await headerText()).includes('debugger: GDB'));
  check('Monaco editor rendered lines', await api.eval(`document.querySelectorAll('.view-line').length`) >= 8);
  await shot('ide-00-initial.png');

  // 2. C run
  await typeInto('#stdin', '7');
  check('stdin typed via keyboard', await api.eval(`document.querySelector('#stdin').value`) === '7');
  await clickBtn('button[title="Run the program (Ctrl+Enter)"]');
  await api.waitFor(`(() => { const t = document.querySelector('[aria-label="Program output"]')?.innerText || ''; return t.includes('Running main.c') && t.includes('sum = 12') && t.includes('Program exited with code 0'); })()`, 20000);
  check('C Run output shows sum = 12', true);

  // 3. Python run
  await setLang('python');
  await api.waitFor(`(document.querySelector('header')?.innerText || '').includes('main.py') && (document.querySelector('header')?.innerText || '').includes('Python 3.12.10')`);
  console.log('HEADER:', await headerText());
  await clickBtn('button[title="Run the program (Ctrl+Enter)"]');
  await api.waitFor(`(() => { const t = document.querySelector('[aria-label="Program output"]')?.innerText || ''; return t.includes('Running main.py') && t.includes('sum = 12') && t.includes('Program exited with code 0'); })()`, 20000);
  check('Python Run output shows sum = 12', true);

  // 4. Java run
  await setLang('java');
  await api.waitFor(`(document.querySelector('header')?.innerText || '').includes('Main.java') && (document.querySelector('header')?.innerText || '').includes('javac 21')`);
  console.log('HEADER:', await headerText());
  await clickBtn('button[title="Run the program (Ctrl+Enter)"]');
  await api.waitFor(`(() => { const t = document.querySelector('[aria-label="Program output"]')?.innerText || ''; return t.includes('Running Main.java') && t.includes('sum = 12') && t.includes('Program exited with code 0'); })()`, 30000);
  check('Java Run output shows sum = 12', true);

  // 5. JavaScript run
  await setLang('javascript');
  await api.waitFor(`(document.querySelector('header')?.innerText || '').includes('main.js') && (document.querySelector('header')?.innerText || '').includes('Node inspector')`);
  console.log('HEADER:', await headerText());
  await clickBtn('button[title="Run the program (Ctrl+Enter)"]');
  await api.waitFor(`(() => { const t = document.querySelector('[aria-label="Program output"]')?.innerText || ''; return t.includes('Running main.js') && t.includes('sum = 12') && t.includes('Program exited with code 0'); })()`, 20000);
  check('JavaScript Run output shows sum = 12', true);

  // 6. C debug with gutter breakpoint
  await setLang('c');
  await api.waitFor(`(document.querySelector('header')?.innerText || '').includes('main.c') && document.querySelectorAll('.margin-view-overlays .line-numbers').length >= 8`);
  const lp = await clickLine(7);
  console.log('clicked line 7 at', Math.round(lp.x), Math.round(lp.y), 'w', Math.round(lp.w), 'h', Math.round(lp.h));
  await api.waitFor(`document.querySelectorAll('.bp').length >= 1`, 5000).catch(() => {});
  const bpCount = await api.eval(`document.querySelectorAll('.bp').length`);
  check('Gutter click adds breakpoint dot on line 7', bpCount >= 1, `bp=${bpCount}`);
  await clickBtn('button[title="Start debugging"]');
  await api.waitFor(`(document.querySelector('aside')?.innerText || '').includes('Paused at breakpoint')`, 25000);
  var cAside = await asideText();
  console.log('--- C ASIDE (breakpoint) ---\n' + cAside);
  check('C paused at breakpoint main.c:7', cAside.includes('main.c:7'));
  check('C variables show a=5 and b=7', /\ba\b/.test(cAside) && /\bb\b/.test(cAside) && cAside.includes('5') && cAside.includes('7'));
  await shot('ide-01-c-debug.png');

  await typeInto('input[aria-label="Watch expression"]', 'a + b');
  await api.clickText('button', 'Add');
  await sleep(700);
  await api.waitFor(`(document.querySelector('aside')?.innerText || '').includes('a + b')`, 5000);
  var watchText = await api.eval(`[...document.querySelectorAll('aside div.font-mono')].map(e => e.innerText.replace(/\\s+/g, ' ')).join(' | ')`);
  console.log('C watches:', watchText);
  check('Watch a + b evaluates to 12 while paused', (await asideText()).includes('a + b') && (await api.eval(`(() => { const rows = [...document.querySelectorAll('aside div.font-mono')].filter(e => e.innerText.includes('a + b')); return rows.some(r => r.innerText.includes('12')); })()`)));

  await api.clickText('button', 'Step over');
  await api.waitFor(`(document.querySelector('aside')?.innerText || '').includes('main.c:8')`, 15000);
  cAside = await asideText();
  console.log('--- C ASIDE (after step over) ---\n' + cAside);
  check('C step over moves to line 8 and computes sum=12', cAside.includes('main.c:8') && cAside.includes('sum') && cAside.includes('12'));

  await api.clickText('button', '▶ Continue');
  await api.waitFor(`!document.querySelector('aside')`, 20000);
  await api.waitFor(`(() => { const t = document.querySelector('[aria-label="Program output"]')?.innerText || ''; return t.includes('sum = 12') && t.includes('Program exited with code 0'); })()`, 10000);
  check('C Continue runs to completion (sum = 12, exit 0)', true);

  // 7. Stop on entry
  await api.click('header input[type="checkbox"]');
  await sleep(200);
  check('Stop on entry checkbox is set before starting', await api.eval(`document.querySelector('header input[type="checkbox"]').checked`) === true);
  await clickBtn('button[title="Start debugging"]');
  await api.waitFor(`(document.querySelector('aside')?.innerText || '').includes('Paused at entry')`, 25000);
  cAside = await asideText();
  console.log('--- C ASIDE (stop on entry) ---\n' + cAside);
  check('C stops at entry', cAside.includes('Paused at entry'));
  await api.clickText('button', '▶ Continue');
  await api.waitFor(`(document.querySelector('aside')?.innerText || '').includes('Paused at breakpoint')`, 15000);
  check('Continue from entry hits line 7 breakpoint', (await asideText()).includes('main.c:7'));
  await api.clickText('button', '▶ Continue');
  await api.waitFor(`!document.querySelector('aside')`, 20000);
  await api.click('header input[type="checkbox"]');
  await sleep(200);
  check('Stop on entry checkbox can be cleared after session', await api.eval(`document.querySelector('header input[type="checkbox"]').checked`) === false);

  // toggle breakpoint off and on again to confirm removal works
  await clickLine(7);
  await sleep(200);
  check('Second gutter click removes breakpoint', await api.eval(`document.querySelectorAll('.bp').length`) === 0);

  // 8. Python debug
  await setLang('python');
  await api.waitFor(`(document.querySelector('header')?.innerText || '').includes('main.py') && document.querySelectorAll('.margin-view-overlays .line-numbers').length >= 4`);
  await clickLine(3);
  await api.waitFor(`document.querySelectorAll('.bp').length >= 1`, 5000).catch(() => {});
  check('Python gutter breakpoint set on line 3', await api.eval(`document.querySelectorAll('.bp').length`) >= 1);
  await clickBtn('button[title="Start debugging"]');
  await api.waitFor(`(document.querySelector('aside')?.innerText || '').includes('Paused at breakpoint')`, 25000);
  var pAside = await asideText();
  console.log('--- PYTHON ASIDE (breakpoint) ---\n' + pAside);
  check('Python paused at main.py:3', pAside.includes('main.py:3'));
  check('Python variables show a=5 and b=7', pAside.includes('a') && pAside.includes('5') && pAside.includes('b') && pAside.includes('7'));
  await shot('ide-02-py-debug.png');
  await api.clickText('button', 'Step over');
  await api.waitFor(`(document.querySelector('aside')?.innerText || '').includes('main.py:4')`, 15000);
  pAside = await asideText();
  console.log('--- PYTHON ASIDE (after step over) ---\n' + pAside);
  check('Python step over computes total=12', pAside.includes('main.py:4') && pAside.includes('total') && pAside.includes('12'));
  await api.clickText('button', '▶ Continue');
  await api.waitFor(`!document.querySelector('aside')`, 20000);
  await api.waitFor(`(() => { const t = document.querySelector('[aria-label="Program output"]')?.innerText || ''; return t.includes('sum = 12') && t.includes('Program exited with code 0'); })()`, 10000);
  check('Python Continue completes (sum = 12)', true);

  // 9. Java debug
  await setLang('java');
  await api.waitFor(`(document.querySelector('header')?.innerText || '').includes('Main.java') && document.querySelectorAll('.margin-view-overlays .line-numbers').length >= 10`);
  await clickLine(9);
  await api.waitFor(`document.querySelectorAll('.bp').length >= 1`, 5000).catch(() => {});
  check('Java gutter breakpoint set on line 9', await api.eval(`document.querySelectorAll('.bp').length`) >= 1);
  await clickBtn('button[title="Start debugging"]');
  await api.waitFor(`(document.querySelector('aside')?.innerText || '').includes('Paused at breakpoint')`, 30000);
  var jAside = await asideText();
  console.log('--- JAVA ASIDE (breakpoint) ---\n' + jAside);
  check('Java paused at Main.java:9', jAside.includes('Main.java:9'));
  await shot('ide-03-java-debug.png');
  await api.clickText('button', 'Step over');
  await api.waitFor(`(document.querySelector('aside')?.innerText || '').includes('Main.java:10')`, 20000);
  jAside = await asideText();
  console.log('--- JAVA ASIDE (after step over) ---\n' + jAside);
  check('Java step over computes sum=12', jAside.includes('Main.java:10') && jAside.includes('sum') && jAside.includes('12'));
  await api.clickText('button', '▶ Continue');
  await api.waitFor(`!document.querySelector('aside')`, 25000);
  await api.waitFor(`(() => { const t = document.querySelector('[aria-label="Program output"]')?.innerText || ''; return t.includes('sum = 12') && t.includes('Program exited with code 0'); })()`, 10000);
  check('Java Continue completes (sum = 12)', true);

  // 10. JavaScript debug
  await setLang('javascript');
  await api.waitFor(`(document.querySelector('header')?.innerText || '').includes('main.js') && document.querySelectorAll('.margin-view-overlays .line-numbers').length >= 7`);
  await clickLine(6);
  await api.waitFor(`document.querySelectorAll('.bp').length >= 1`, 5000).catch(() => {});
  check('JavaScript gutter breakpoint set on line 6', await api.eval(`document.querySelectorAll('.bp').length`) >= 1);
  await clickBtn('button[title="Start debugging"]');
  await api.waitFor(`(document.querySelector('aside')?.innerText || '').includes('Paused at breakpoint')`, 30000);
  var jsAside = await asideText();
  console.log('--- JS ASIDE (breakpoint) ---\n' + jsAside);
  check('JavaScript paused at main.js:6', jsAside.includes('main.js:6'));
  check('JavaScript variables show a=5 and b=7', jsAside.includes('a') && jsAside.includes('5') && jsAside.includes('b') && jsAside.includes('7'));
  await shot('ide-04-js-debug.png');
  await api.clickText('button', 'Step over');
  await api.waitFor(`(document.querySelector('aside')?.innerText || '').includes('main.js:7')`, 20000);
  jsAside = await asideText();
  console.log('--- JS ASIDE (after step over) ---\n' + jsAside);
  check('JavaScript step over computes sum=12', jsAside.includes('main.js:7') && jsAside.includes('sum') && jsAside.includes('12'));
  await api.clickText('button', '▶ Continue');
  await api.waitFor(`!document.querySelector('aside')`, 25000);
  await api.waitFor(`(() => { const t = document.querySelector('[aria-label="Program output"]')?.innerText || ''; return t.includes('sum = 12') && t.includes('Program exited with code 0'); })()`, 10000);
  check('JavaScript Continue completes (sum = 12)', true);

  // 11. Terminal UI
  await clickBtn('button[title="Open the terminal"]');
  await api.waitFor(`!!document.querySelector('input[aria-label="Terminal command"]')`, 5000);
  const termBanner = await api.eval(`document.querySelector('[aria-label="Terminal output"]')?.parentElement?.innerText || ''`);
  check('Terminal shows non-sandboxed warning', termBanner.includes('not sandboxed'));
  console.log('TERM PROMPT:', JSON.stringify(await promptTitle()));
  check('Terminal starts in app folder', (await promptTitle()).replace(/\\/g, '/').endsWith('/uncode'));

  await typeInto('input[aria-label="Terminal command"]', 'echo hello-from-ui');
  await api.click('form button[type="submit"]');
  await api.waitFor(`[...document.querySelectorAll('[aria-label="Terminal output"] > span')].map(e => e.textContent).join('').includes('hello-from-ui')`, 15000);

  await typeInto('input[aria-label="Terminal command"]', 'cd tools');
  await api.click('form button[type="submit"]');
  await api.waitFor(`(document.querySelector('form span[title]')?.getAttribute('title') || '').replace(/\\\\/g, '/').endsWith('/uncode/tools')`, 15000);
  check('Terminal cd updates prompt to tools folder', true);

  await typeInto('input[aria-label="Terminal command"]', 'python --version');
  await api.click('form button[type="submit"]');
  await api.waitFor(`[...document.querySelectorAll('[aria-label="Terminal output"] > span')].map(e => e.textContent).join('').includes('Python 3.12.10')`, 15000);
  check('Terminal runs bundled python after cd', true);

  await typeInto('input[aria-label="Terminal command"]', `python -c "import time; print('started', flush=True); time.sleep(30)"`);
  await api.click('form button[type="submit"]');
  await api.waitFor(`[...document.querySelectorAll('[aria-label="Terminal output"] > span')].map(e => e.textContent).join('').includes('started')`, 15000);
  await api.clickText('button', 'Stop');
  await api.waitFor(`(document.querySelector('[aria-label="Terminal output"]')?.innerText || '').includes('[Stopped by user]')`, 15000);
  check('Terminal Stop stops a running command', true);
  await shot('ide-05-terminal.png');

  // history with ArrowUp
  await api.click('input[aria-label="Terminal command"]');
  await api.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38, nativeVirtualKeyCode: 38 });
  await api.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38, nativeVirtualKeyCode: 38 });
  await sleep(200);
  check('Terminal ArrowUp recalls previous command', (await api.eval(`document.querySelector('input[aria-label="Terminal command"]').value`)).includes('time.sleep(30)'));

  // 12. console errors
  const errs = api.logs.filter(l => l.type === 'error' || l.type === 'exception' || l.type === 'assert');
  console.log('CONSOLE ERRORS:', JSON.stringify(errs));
  check('No browser console errors/exceptions', errs.length === 0);

  const failed = results.filter(r => !r.ok);
  console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) { console.log('FAILED: ' + failed.map(f => f.name).join('; ')); process.exitCode = 1; }
} catch (e) {
  console.error('E2E ERROR:', e && e.stack || e);
  process.exitCode = 1;
  try {
    if (api) {
      await api.shot(`${OUT}/ide-error.png`);
      console.error('STATE:', JSON.stringify({
        header: await api.eval(`document.querySelector('header')?.innerText || ''`),
        aside: await api.eval(`document.querySelector('aside')?.innerText || ''`),
        out: await api.eval(`document.querySelector('[aria-label="Program output"]')?.innerText || ''`),
        term: await api.eval(`document.querySelector('[aria-label="Terminal output"]')?.innerText || ''`),
        logs: api.logs.slice(-10),
      }, null, 2));
    }
  } catch {}
} finally {
  try { api && api.close(); } catch {}
  spawnSync('taskkill', ['/pid', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' });
}
