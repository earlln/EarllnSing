// 공통 유틸리티

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** 간단한 DOM 생성 도우미: el('div.cls', {onclick}, [children]) */
export function el(tag, attrs = {}, children = []) {
  const [name, ...classes] = tag.split('.');
  const node = document.createElement(name || 'div');
  if (classes.length) node.className = classes.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of [].concat(children)) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

let toastTimer;
export function toast(msg, ms = 2200) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

/** 유튜브 링크/ID에서 11자리 영상 ID를 추출한다. 없으면 null */
export function parseYouTubeId(input) {
  if (!input) return null;
  const s = String(input).trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  const patterns = [
    /(?:youtube\.com|youtube-nocookie\.com)\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/|v\/)([\w-]{11})/i,
    /youtu\.be\/([\w-]{11})/i,
    /music\.youtube\.com\/watch\?(?:[^#]*&)?v=([\w-]{11})/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) return m[1];
  }
  return null;
}

/** 텍스트 안에서 처음 나오는 유튜브 URL을 찾는다 (공유 텍스트 대응) */
export function findYouTubeUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s]*(?:youtube\.com|youtu\.be)[^\s]*/i);
  return m ? m[0] : null;
}

/**
 * 유튜브 영상 제목에서 곡 제목/가수를 추정한다.
 * - TJ: "[TJ노래방] 좋은날 - 아이유 / TJ Karaoke"  → 제목 - 가수
 * - KY: "[KY 금영노래방] 아이유 - 좋은날 (KY.46406)" → 가수 - 제목
 * - 그 외: "가수 - 제목" 으로 가정
 */
export function parseVideoTitle(rawTitle, channel = '') {
  let t = String(rawTitle || '').trim();
  const src = `${t} ${channel}`;
  const isTJ = /TJ\s*노래방|TJ\s*Karaoke|\[TJ|TJ미디어|TJ Media/i.test(src);
  const isKY = /KY\s*Karaoke|금영|\[KY|KY\.\d+|KY ENTERTAINMENT/i.test(src);

  t = t
    .replace(/\[[^\]]*\]|【[^】]*】/g, ' ')
    .replace(/\/\s*(TJ|KY)\s*Karaoke.*$/i, ' ')
    .replace(/\((?:KY|TJ)\.?\s*\d+\)/gi, ' ')
    .replace(/\((?:[^)]*(?:MR|Inst|instrumental|노래방|karaoke|가사|lyrics|official|M\/V|MV|audio)[^)]*)\)/gi, ' ')
    .replace(/\b(?:MR|Inst\.?|Instrumental|Karaoke|Official\s*(?:Music\s*)?Video|Official\s*Audio|M\/V|MV|Lyrics?)\b/gi, ' ')
    .replace(/노래방|반주|가사/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let parts = t.split(/\s+[-–—_|]\s+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2 && (t.match(/[-–—]/g) || []).length === 1) {
    parts = t.split(/\s*[-–—]\s*/).map((p) => p.trim()).filter(Boolean);
  }
  let title = t;
  let artist = '';
  if (parts.length >= 2) {
    if (isTJ) { title = parts[0]; artist = parts.slice(1).join(' '); }
    else { artist = parts[0]; title = parts.slice(1).join(' '); }
  } else if (channel && !isTJ && !isKY) {
    artist = String(channel).replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim();
  }
  const clean = (s) => s.replace(/^[\s"'“”]+|[\s"'“”]+$/g, '').trim();
  return { title: clean(title) || clean(String(rawTitle || '')), artist: clean(artist) };
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
