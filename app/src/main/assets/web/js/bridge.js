// 안드로이드 네이티브 기능 연결부.
// 앱 안에서는 window.SingNative(WebViewCompat.addWebMessageListener 로 앱 페이지에만 주입됨)로
// 메시지를 주고받고, 일반 브라우저(개발/테스트)에서는 웹 대체 동작을 쓴다.

const native = () => (window.SingNative && typeof window.SingNative.postMessage === 'function' ? window.SingNative : null);
export const isNative = () => !!native();

let seq = 0;
const pending = new Map();

if (native()) {
  native().addEventListener('message', (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.body);
    else p.reject(new Error(msg.body || '요청 실패'));
  });
}

function send(type, payload = {}) {
  const n = native();
  if (n) n.postMessage(JSON.stringify({ type, ...payload }));
}

function request(type, payload = {}, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const id = `r${++seq}`;
    const timer = timeoutMs ? setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('시간 초과')); }
    }, timeoutMs) : 0;
    pending.set(id, { resolve, reject, timer });
    send(type, { id, ...payload });
  });
}

/** 네이티브에 페이지 준비 완료를 알린다 (대기 중인 공유 링크를 받기 위해) */
export function notifyReady() { send('ready'); }

/** GET 요청 (네이티브에서는 CORS 제약 없이 요청) → 응답 본문 문자열 */
export function httpGet(url) {
  if (!native()) {
    return fetch(url).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    });
  }
  return request('httpGet', { url });
}

export async function httpGetJson(url) {
  return JSON.parse(await httpGet(url));
}

/** 외부 앱(유튜브 앱/브라우저)으로 열기 */
export function openExternal(url) {
  if (native()) send('openExternal', { url });
  else window.open(url, '_blank');
}

/** 파일로 저장 (안드로이드: 저장 위치 선택 화면) */
export function saveFile(filename, content) {
  if (native()) { request('saveFile', { name: filename, content }, 0).catch(() => {}); return; }
  const blob = new Blob([content], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function keepScreenOn(on) { send('keepScreenOn', { on: !!on }); }

export function setImmersive(on) { send('immersive', { on: !!on }); }

/** 클립보드 텍스트 읽기 */
export async function readClipboard() {
  if (native()) {
    try { return (await request('readClipboard', {}, 3000)) || ''; } catch { return ''; }
  }
  try { return await navigator.clipboard.readText(); } catch { return ''; }
}

/** 재생 중에는 가로 화면 고정 */
export function setLandscape(on) { send('landscape', { on: !!on }); }

/** 상태바 아이콘 색: 밝은 화면이면 어두운 아이콘 */
export function setStatusBarLight(light) { send('statusBar', { light: !!light }); }
