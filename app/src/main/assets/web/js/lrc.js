// LRC 가사 파싱/생성 및 가사 타이밍 계산
//
// 지원 형식
//   [mm:ss.xx]가사           줄 단위 타이밍
//   [mm:ss.xx]<mm:ss.xx>단어 <mm:ss.xx>단어   단어 단위 타이밍(Enhanced LRC)
//   [mm:ss.xx]               빈 줄 = 간주(앞 줄의 끝)
//   [offset:+/-ms]           전체 오프셋

const TIME_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const WORD_RE = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;

function toSec(m, s, frac) {
  let f = 0;
  if (frac) f = Number(frac) / Math.pow(10, frac.length);
  return Number(m) * 60 + Number(s) + f;
}

export function hasTimestamps(text) {
  TIME_RE.lastIndex = 0;
  return TIME_RE.test(String(text || ''));
}

/**
 * @returns {{lines: Array<{t:number,text:string,words:Array<{t:number,text:string}>|null,end:number}>, plain: boolean}}
 */
export function parseLrc(text) {
  const raw = String(text || '').replace(/\r/g, '');
  let offset = 0;
  const lines = [];
  for (const rowRaw of raw.split('\n')) {
    const row = rowRaw.trim();
    const off = row.match(/^\[offset:\s*([+-]?\d+)\s*\]/i);
    if (off) { offset = Number(off[1]) / 1000; continue; }
    if (/^\[(ar|ti|al|by|re|ve|length|au|#):/i.test(row)) continue;

    const times = [];
    TIME_RE.lastIndex = 0;
    let m;
    let lastIdx = 0;
    while ((m = TIME_RE.exec(row)) && m.index === lastIdx) {
      times.push(toSec(m[1], m[2], m[3]));
      lastIdx = TIME_RE.lastIndex;
    }
    if (!times.length) continue;
    let body = row.slice(lastIdx);

    let words = null;
    WORD_RE.lastIndex = 0;
    if (WORD_RE.test(body)) {
      words = [];
      WORD_RE.lastIndex = 0;
      const parts = body.split(/(<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>)/);
      let cur = null;
      for (const p of parts) {
        const wm = p.match(/^<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>$/);
        if (wm) cur = toSec(wm[1], wm[2], wm[3]);
        else if (p && cur != null) words.push({ t: cur, text: p });
        else if (p && words.length) words[words.length - 1].text += p;
      }
      body = words.map((w) => w.text).join('');
    }
    for (const t of times) {
      lines.push({ t, text: body.trim(), words: words && times.length === 1 ? words : null, end: 0 });
    }
  }

  lines.sort((a, b) => a.t - b.t);
  for (const l of lines) {
    l.t -= offset;
    if (l.words) for (const w of l.words) w.t -= offset;
  }
  // 각 줄의 끝 시각 계산: 다음 줄 시작 직전까지, 단 너무 길게 늘어지지 않게 제한
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const next = lines[i + 1];
    const nextT = next ? next.t : l.t + 6;
    if (l.words && l.words.length) {
      const lastW = l.words[l.words.length - 1];
      l.end = Math.min(nextT, Math.max(lastW.t + 0.6, lastW.t + lastW.text.length * 0.25));
    } else {
      const natural = l.t + Math.max(1.5, l.text.length * 0.42 + 0.8);
      l.end = Math.max(l.t + 0.3, Math.min(nextT - 0.15, natural));
    }
  }
  return { lines, plain: lines.length === 0 };
}

/** 노래할 줄만 (빈 줄=간주 표시 제외) */
export function sungLines(parsed) {
  return parsed.lines.filter((l) => l.text);
}

/** 줄이 시각 t(가사 기준 시간)에서 얼마나 진행되었는지 0~1 */
export function lineProgress(line, t) {
  if (t <= line.t) return 0;
  if (t >= line.end) return 1;
  if (line.words && line.words.length) {
    const total = line.text.length || 1;
    let before = 0;
    for (let i = 0; i < line.words.length; i++) {
      const w = line.words[i];
      const nextT = i + 1 < line.words.length ? line.words[i + 1].t : line.end;
      if (t < w.t) return before / total;
      if (t < nextT) {
        const frac = (t - w.t) / Math.max(0.05, nextT - w.t);
        return (before + w.text.length * Math.min(1, frac)) / total;
      }
      before += w.text.length;
    }
    return 1;
  }
  return (t - line.t) / Math.max(0.05, line.end - line.t);
}

/** 현재 노래 중이거나 다음에 부를 줄 인덱스 (sung 배열 기준) */
export function currentIndex(lines, t) {
  // t 이전에 시작한 마지막 줄
  let idx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].t <= t) idx = i;
    else break;
  }
  return idx;
}

/**
 * 간주 점프 목표 시각(가사 기준). 없으면 null.
 * 현재 부르는 줄이 끝났고 다음 줄까지 minGap초 이상 남았으면 다음 줄 leadIn초 전으로.
 */
export function interludeTarget(lines, t, minGap = 7, leadIn = 4) {
  if (!lines.length) return null;
  const idx = currentIndex(lines, t);
  const next = lines[idx + 1];
  if (!next) return null;
  const curEnd = idx >= 0 ? lines[idx].end : -Infinity;
  if (t < curEnd - 0.2) {
    // 아직 부르는 중이면 그 다음 간주를 찾지 않고 null
    return null;
  }
  if (next.t - t >= minGap) return next.t - leadIn;
  return null;
}

function fmt(sec) {
  if (sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

/** 시간 정보가 담긴 줄 배열 → LRC 텍스트 */
export function toLrc(entries) {
  return entries.map((e) => `[${fmt(e.t)}]${e.text || ''}`).join('\n');
}

/** LRC 혹은 일반 가사에서 순수 가사 줄만 추출 */
export function plainLines(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.replace(TIME_RE, '').replace(WORD_RE, '').trim())
    .filter((l) => l && !/^\[(ar|ti|al|by|offset|re|ve|length):/i.test(l));
}
