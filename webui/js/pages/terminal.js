// pages/terminal.js — #/Terminal: xterm.js over a WebSocket to the daemon's
// PTY (issue #16). Root PTY, resize wired both ways, ~10k scrollback,
// reconnect affordance on drop. The PTY lives exactly as long as this page's
// socket; the daemon also idle-reaps at 15 min. Mock mode has no daemon, so
// the page says so honestly instead of spinning on a dead socket.
import { esc } from '../util.js';
import { icon } from '../ui.js';

export const title = () => 'Terminal';

let seq = 0;

export function render() {
  return `<div class="card">
    <div class="card-head">
      <h2>${icon('terminal')} Terminal</h2>
      <span class="sep"></span>
      <span class="sub" id="term-state">connecting…</span>
      <button class="btn sm" id="term-reconnect" hidden>${icon('refresh')} Reconnect</button>
    </div>
    <div class="card-body tight" style="padding:.5rem">
      <div id="term-host" style="height:calc(100vh - 20rem);min-height:24rem"></div>
    </div>
  </div>`;
}

function loadScript(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('failed to load ' + src));
    document.head.appendChild(s);
  });
}
function loadCss(href) {
  if (document.querySelector(`link[href="${href}"]`)) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = href;
  document.head.appendChild(l);
}

export function mount(ctx, root) {
  const host = root.querySelector('#term-host');
  const stateEl = root.querySelector('#term-state');
  const rbtn = root.querySelector('#term-reconnect');
  const mock = !!document.body.dataset.mock;
  let ws = null, term = null, dead = false, mySeq = ++seq;
  let fitHandler = () => {};

  if (mock) {
    host.innerHTML = `<div class="empty"><h3>No terminal in mock mode</h3>
      <p>The shell PTY lives in the Ubunraid daemon (<code>GET /api/terminal/ws</code>).
      Mock mode has no daemon — run against a real box to use the terminal.</p></div>`;
    stateEl.textContent = 'mock mode';
    return () => {};
  }

  const setState = (t, err = false) => { if (!dead && stateEl) stateEl.innerHTML = err ? `<span class="err">${t}</span>` : esc(t); };

  const connect = () => {
    rbtn.hidden = true;
    setState('connecting…');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/api/terminal/ws`);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { setState('connected · root shell'); sendResize(); };
    ws.onmessage = (e) => {
      if (typeof e.data === 'string') return;
      term?.write(new Uint8Array(e.data));
    };
    ws.onclose = (ev) => {
      if (dead) return;
      setState(`session ended${ev.reason ? ' — ' + esc(ev.reason) : ''}`, true);
      rbtn.hidden = false;
    };
    ws.onerror = () => setState('connection error', true);
  };

  const sendResize = () => {
    if (!term || !ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ t: 'resize', cols: term.cols, rows: term.rows }));
  };

  const start = async () => {
    try {
      loadCss('/js/vendor/xterm/xterm.css');
      await loadScript('/js/vendor/xterm/xterm.js');
    } catch (e) {
      setState('xterm.js missing', true);
      return;
    }
    if (dead || mySeq !== seq) return;
    term = new window.Terminal({
      cursorBlink: true,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 13,
      scrollback: 10000,
      theme: { background: '#0d1117', foreground: '#e6edf3' },
    });
    term.onData((d) => { if (ws && ws.readyState === WebSocket.OPEN) ws.send(new TextEncoder().encode(d)); });
    term.onResize(sendResize);
    term.open(host);
    // fit without the addon: derive cells from the container size
    const fit = () => {
      const cols = Math.max(20, Math.floor(host.clientWidth / 8));
      const rows = Math.max(6, Math.floor(host.clientHeight / 17));
      if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows);
    };
    fit();
    fitHandler = fit;
    window.addEventListener('resize', fitHandler);
    connect();
    rbtn.addEventListener('click', connect);
    term.focus();
  };
  start();

  return () => {
    dead = true;
    window.removeEventListener('resize', fitHandler);
    if (ws) { try { ws.close(1000, 'page closed'); } catch { /* already gone */ } }
    term?.dispose();
  };
}
