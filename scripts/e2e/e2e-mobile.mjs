// Phone-viewport end-to-end check for UNCODE (390x844, mobile + touch emulation, no npm deps).
// Usage: node scripts/e2e/e2e-mobile.mjs            (local http://127.0.0.1:3000)
//        UNCODE_URL="https://.../?key=..." node scripts/e2e/e2e-mobile.mjs   (public link)
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from './cdp.mjs';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = join(tmpdir(), 'uncode-e2e');
const BASE = process.env.UNCODE_URL || 'http://127.0.0.1:3000';
const W = 390, H = 844;
mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`);
}

const profile = join(OUT, 'chrome-profile-mobile');
rmSync(profile, { recursive: true, force: true });
const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=9338', '--remote-debugging-address=127.0.0.1',
  `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu',
  `--window-size=${W},${H}`, '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  'about:blank',
], { stdio: 'ignore' });

let api;
try {
  api = await connect(9338);
  await api.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true });
  await api.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await api.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' });
  const shot = async (name) => { await api.shot(`${OUT}/${name}`); };
  const touch = async (x, y) => {
    await api.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, radiusX: 2, radiusY: 2, force: 1, id: 1 }] });
    await sleep(50);
    await api.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(280);
  };
  const rectOf = (expr) => api.eval(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height }; })()`);
  const tapSel = async (sel) => {
    const r = await rectOf(`document.querySelector(${JSON.stringify(sel)})`);
    if (!r) throw new Error('not found ' + sel);
    await touch(r.x, r.y);
    return r;
  };
  const tapText = async (tag, text) => {
    const pos = await api.eval(`(() => {
      const els = [...document.querySelectorAll(${JSON.stringify(tag)})].filter(e => !e.disabled);
      const el = els.find(e => (e.textContent || '').trim() === ${JSON.stringify(text)} || (e.getAttribute('aria-label') || '') === ${JSON.stringify(text)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!pos) throw new Error(`tapText: not found/enabled ${tag} ${text}`);
    await touch(pos.x, pos.y);
  };
  const outText = () => api.eval(`document.querySelector('[aria-label="Program output"]')?.innerText || ''`);
  const asideText = () => api.eval(`document.querySelector('aside')?.innerText || ''`);
  const noOverflow = () => api.eval(`document.documentElement.scrollWidth <= window.innerWidth + 1 && document.body.scrollWidth <= window.innerWidth + 1`);
  const inViewportX = (r) => r.left >= -1 && r.right <= W + 1;

  await api.goto(BASE);
  await api.waitFor(`!!document.querySelector('.monaco-editor .line-numbers') && (document.querySelector('header')?.innerText || '').includes('main.c')`, 30000);

  check('Mobile viewport meta is width=device-width', String(await api.eval(`document.querySelector('meta[name="viewport"]')?.content || ''`)).includes('width=device-width'));
  check('No horizontal overflow on initial layout', await noOverflow());
  const headerRects = await api.eval(`(() => {
    const q = s => document.querySelector(s);
    const r = el => el ? (() => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; })() : null;
    return { lang: r(q('select[aria-label="Language"]')), run: r(q('button[title="Run the program (Ctrl+Enter)"]')), dbg: r(q('button[title="Start debugging"]')), term: r(q('button[title="Open the terminal"]')) };
  })()`);
  check('Language switch, Run, Debug, Terminal buttons fit phone width', Object.values(headerRects).every(r => r && inViewportX(r)));
  check('Editor is visible on phone', await api.eval(`(() => { const el = document.querySelector('.monaco-editor'); if (!el) return false; const b = el.getBoundingClientRect(); return b.width > 200 && b.height > 120; })()`));
  await shot('mobile-00-initial.png');

  // C run with touch input
  await tapSel('#stdin');
  await api.send('Input.insertText', { text: '7' });
  await sleep(200);
  check('Stdin receives text after tapping the box', await api.eval(`document.querySelector('#stdin').value`) === '7');
  await tapSel('button[title="Run the program (Ctrl+Enter)"]');
  await api.waitFor(`(() => { const t = document.querySelector('[aria-label="Program output"]')?.innerText || ''; return t.includes('sum = 12') && t.includes('Program exited with code 0'); })()`, 25000);
  check('C Run works from phone (sum = 12)', true);

  // Python debug with touch gutter breakpoint
  await api.setInput('select[aria-label="Language"]', 'python');
  await sleep(700);
  await api.waitFor(`(document.querySelector('header')?.innerText || '').includes('main.py')`);
  const gutter = await rectOf(`([...document.querySelectorAll('.margin-view-overlays .line-numbers')].find(e => e.textContent.trim() === '3'))`);
  if (!gutter) throw new Error('line 3 gutter not found');
  await touch(gutter.x, gutter.y);
  await api.waitFor(`document.querySelectorAll('.bp').length >= 1`, 3000).catch(() => {});
  const bps = await api.eval(`document.querySelectorAll('.bp').length`);
  check('Tapping the gutter adds a breakpoint', bps >= 1, `bp=${bps}`);

  await tapSel('button[title="Start debugging"]');
  await api.waitFor(`(document.querySelector('aside')?.innerText || '').includes('Paused at breakpoint')`, 25000);
  const a1 = await asideText();
  check('Python paused at main.py:3 on phone', a1.includes('main.py:3'));
  check('Variables visible in phone debugger panel', /\ba\b/.test(a1) && a1.includes('5') && /\bb\b/.test(a1) && a1.includes('7'));
  const asideR = await rectOf(`document.querySelector('aside')`);
  check('Debugger panel stacks full-width below the editor on phone', asideR && asideR.w >= W - 2, JSON.stringify(asideR));
  check('No horizontal overflow with debugger open', await noOverflow());
  const cont = await rectOf(`[...document.querySelectorAll('aside button')].find(b => (b.textContent || '').trim() === '▶ Continue')`);
  check('Continue button fits phone width', !!cont && inViewportX(cont));
  await shot('mobile-01-debug.png');

  await tapText('button', 'Step over');
  await api.waitFor(`(document.querySelector('aside')?.innerText || '').includes('main.py:4')`, 15000);
  const a2 = await asideText();
  check('Step over computes total=12 on phone', a2.includes('main.py:4') && a2.includes('total') && a2.includes('12'));

  await tapText('button', '▶ Continue');
  await api.waitFor(`!document.querySelector('aside')`, 25000);
  await api.waitFor(`(() => { const t = document.querySelector('[aria-label="Program output"]')?.innerText || ''; return t.includes('sum = 12') && t.includes('Program exited with code 0'); })()`, 12000);
  check('Continue completes on phone (sum = 12)', true);

  // Terminal on phone
  await tapSel('button[title="Open the terminal"]');
  await api.waitFor(`!!document.querySelector('input[aria-label="Terminal command"]')`, 5000);
  check('Terminal warning visible on phone', await api.eval(`(document.querySelector('[aria-label="Terminal output"]')?.parentElement?.innerText || '').includes('not sandboxed')`));
  await tapSel('input[aria-label="Terminal command"]');
  await api.send('Input.insertText', { text: 'echo mobile-ok' });
  await sleep(200);
  await tapText('button', 'Run');
  await api.waitFor(`[...document.querySelectorAll('[aria-label="Terminal output"] > span')].map(e => e.textContent).join('').includes('mobile-ok')`, 20000);
  check('Terminal runs a command from phone', true);
  check('Terminal layout has no horizontal overflow', await noOverflow());
  await shot('mobile-02-terminal.png');

  const errs = api.logs.filter(l => l.type === 'error' || l.type === 'exception' || l.type === 'assert');
  console.log('CONSOLE ERRORS:', JSON.stringify(errs));
  check('No browser console errors on phone', errs.length === 0);

  const failed = results.filter(r => !r.ok);
  console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) { console.log('FAILED: ' + failed.map(f => f.name).join('; ')); process.exitCode = 1; }
} catch (e) {
  console.error('E2E ERROR:', e && e.stack || e);
  process.exitCode = 1;
  try {
    if (api) {
      await api.shot(`${OUT}/mobile-error.png`);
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
