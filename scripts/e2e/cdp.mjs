// Minimal CDP client using Node's built-in WebSocket (no npm deps).
import { readFileSync } from 'node:fs';

export async function connect(port = 9333) {
  let list;
  for (let i = 0; i < 50; i++) {
    try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (list.some(t => t.type === 'page')) break; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  const target = list.find(t => t.type === 'page');
  if (!target) throw new Error('no page target');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map(); const listeners = new Map();
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
    else if (msg.method) { for (const l of listeners.get(msg.method) || []) l(msg.params); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  const once = (method, timeout = 30000) => new Promise((res, rej) => { const arr = listeners.get(method) || []; const fn = p => { clearTimeout(t); const a = listeners.get(method); a.splice(a.indexOf(fn), 1); res(p); }; arr.push(fn); listeners.set(method, arr); const t = setTimeout(() => rej(new Error('timeout ' + method)), timeout); });
  const on = (method, fn) => { const arr = listeners.get(method) || []; arr.push(fn); listeners.set(method, arr); };
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable'); await send('DOM.enable');
  const logs = []; const dialogs = [];
  on('Page.javascriptDialogOpening', p => { dialogs.push(p.message); send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); });
  on('Runtime.consoleAPICalled', p => logs.push({ type: p.type, text: p.args.map(a => a.value ?? a.description ?? '').join(' ') }));
  on('Runtime.exceptionThrown', p => logs.push({ type: 'exception', text: p.exceptionDetails.exception?.description || p.exceptionDetails.text }));
  const api = {
    send, on, once, logs, dialogs,
    async goto(url) { const loaded = once('Page.loadEventFired'); await send('Page.navigate', { url }); await loaded; },
    async eval(expression) {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async waitFor(expression, timeout = 30000, interval = 300) {
      const end = Date.now() + timeout;
      for (;;) {
        const v = await api.eval(expression).catch(() => null);
        if (v) return v;
        if (Date.now() > end) throw new Error('waitFor timeout: ' + expression);
        await new Promise(r => setTimeout(r, interval));
      }
    },
    async rect(selector) {
      return api.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, text: (el.textContent || '').trim().slice(0, 40) }; })()`);
    },
    async mouse(x, y) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    },
    async click(selector, { nth = 0 } = {}) {
      const r = await api.eval(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(selector)})]; const el = els[${nth}]; if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40), disabled: !!el.disabled }; })()`);
      if (!r) throw new Error('click: not found ' + selector);
      if (r.disabled) throw new Error('click: disabled ' + selector + ' (' + r.text + ')');
      await api.mouse(r.x, r.y);
      return r;
    },
    async clickText(tag, text) {
      // click the first enabled <tag> whose trimmed text or aria-label equals the given text
      const sel = `${tag}:not([disabled])`;
      const idx = await api.eval(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})]; return els.findIndex(e => (e.textContent || '').trim() === ${JSON.stringify(text)} || (e.getAttribute('aria-label') || '') === ${JSON.stringify(text)}); })()`);
      if (idx < 0) throw new Error('clickText: not found/enabled ' + tag + ' ' + text);
      return api.click(sel, { nth: idx });
    },
    async setInput(selector, value) {
      return api.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing'; const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); return el.value; })()`);
    },
    async replaceEditorText(text) {
      const r = await api.eval(`(() => { const el = document.querySelector('.monaco-editor .view-lines'); if (!el) return null; el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + 30, y: b.top + 12 }; })()`);
      if (!r) throw new Error('no editor');
      await api.mouse(r.x, r.y);
      await new Promise(r => setTimeout(r, 200));
      const key = async (type, k, code, vk) => send('Input.dispatchKeyEvent', { type, modifiers: 2, key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
      await key('keyDown', 'a', 'KeyA', 65); await key('keyUp', 'a', 'KeyA', 65);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 });
      await new Promise(r => setTimeout(r, 150));
      // Paste through a synthetic ClipboardEvent so Monaco inserts the text verbatim (no auto-indent).
      await api.eval(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(text)}); const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); (document.activeElement || document.body).dispatchEvent(ev); })()`);
      await new Promise(r => setTimeout(r, 400));
      return api.editorValue();
    },
    async editorValue() {
      return api.eval(`(() => { const raw = JSON.parse(localStorage.getItem('uncode') || '{}'); return raw; })()`);
    },
    async shot(file, fullPage = false) {
      const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: fullPage });
      const { writeFileSync } = await import('node:fs'); writeFileSync(file, Buffer.from(r.data, 'base64')); return file;
    },
    async setViewport(width, height) { await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); },
    close() { ws.close(); },
  };
  return api;
}
