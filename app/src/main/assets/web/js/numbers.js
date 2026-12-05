// 태진(TJ)·금영(KY) 노래방 번호 찾기
//
// 공식 API가 없어 공개된 비공식 노래방 번호 검색 서비스(api.manana.kr)를 사용한다.
// 서비스가 멈추거나 응답 형식이 바뀌면 빈 결과를 돌려주고, 사용자는 직접 입력할 수 있다.
// 금영 노래방 영상 제목의 "(KY.46406)" 같은 번호도 뽑아 쓴다.

import { httpGetJson } from './bridge.js';

const BASE = 'https://api.manana.kr/karaoke';
export const BRANDS = { tj: 'tj', ky: 'kumyoung' };

/** 영상 제목에 들어 있는 노래방 번호 */
export function numbersFromTitle(title) {
  const t = String(title || '');
  const out = {};
  const ky = t.match(/KY[.\s#-]*(\d{4,6})\b/i) || t.match(/금영[^\d]{0,6}(\d{4,6})\b/);
  if (ky) out.ky = ky[1];
  const tj = t.match(/\bTJ[.\s#-]*(\d{4,6})\b/i) || t.match(/태진[^\d]{0,6}(\d{4,6})\b/);
  if (tj) out.tj = tj[1];
  return out;
}

const norm = (s) => String(s || '')
  .toLowerCase()
  .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
  .replace(/[^0-9a-z가-힣]/g, '');

// "아이유(IU)" 같이 괄호 안 다른 이름도 비교한다
const nameVariants = (s) => {
  const raw = String(s || '');
  const inner = [...raw.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]);
  return [raw, ...inner].map(norm).filter(Boolean);
};

/** 응답 한 항목을 { no, title, singer } 로 (응답 형식이 조금 달라도 받아들인다) */
function toItem(r) {
  if (!r || typeof r !== 'object') return null;
  const no = String(r.no ?? r.number ?? r.songNo ?? '').trim();
  if (!/^\d{3,7}$/.test(no)) return null;
  return { no, title: r.title || r.name || '', singer: r.singer || r.artist || '' };
}

async function query(kind, keyword, brand) {
  const url = `${BASE}/${kind}/${encodeURIComponent(keyword)}.json?brand=${brand}`;
  const data = await httpGetJson(url);
  const arr = Array.isArray(data) ? data : Array.isArray(data && data.data) ? data.data : [];
  return arr.map(toItem).filter(Boolean);
}

/** "Good Day(좋은 날)" → ["Good Day", "좋은 날", ...] */
function titleVariants(title) {
  const raw = String(title || '').trim();
  const outside = raw.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  const inner = [...raw.matchAll(/\(([^)]*)\)/g)].map((m) => m[1].trim());
  return [...new Set([outside, ...inner, raw].filter((v) => v && norm(v)))];
}

function score(item, title, artist) {
  const it = norm(item.title);
  let best = -1;
  for (const v of titleVariants(title)) {
    const t = norm(v);
    if (it === t) best = Math.max(best, 10);
    else if (t && it && (it.includes(t) || t.includes(it))) best = Math.max(best, 5);
  }
  if (best < 0) return -1;
  let s = best;
  if (artist) {
    const singers = nameVariants(item.singer);
    const artists = nameVariants(artist);
    if (artists.some((a) => singers.some((g) => g && a && (g.includes(a) || a.includes(g))))) s += 8;
    else s -= 4;
  }
  return s;
}

/** 괄호 밖 이름과 괄호 안 이름: "아이유(IU)" → ["아이유", "IU"] */
function plainNames(s) {
  const raw = String(s || '');
  return [raw.replace(/\([^)]*\)/g, '').trim(), ...[...raw.matchAll(/\(([^)]*)\)/g)].map((m) => m[1].trim())].filter(Boolean);
}

/** 한 브랜드에서 잘 맞는 번호 후보들 (점수순). 가수까지 맞으면 점수가 13 이상 */
export async function findBrand(brandKey, title, artist) {
  const brand = BRANDS[brandKey];
  const seen = new Map();
  const add = (list) => { for (const it of list) if (!seen.has(it.no)) seen.set(it.no, { ...it, score: score(it, title, artist) }); };
  const ranked = () => [...seen.values()].filter((it) => it.score >= 0).sort((a, b) => b.score - a.score);
  const good = () => { const r = ranked(); return r.length && (!artist || r[0].score >= 13); };

  // 제목(괄호 밖/안)으로 찾고, 가수까지 맞는 곡이 없으면 가수 이름으로도 찾는다
  for (const kw of titleVariants(title)) {
    add(await query('song', kw, brand).catch(() => []));
    if (good()) return ranked();
  }
  for (const kw of plainNames(artist)) {
    add(await query('singer', kw, brand).catch(() => []));
    if (good()) return ranked();
  }
  return ranked();
}

/** 태진·금영 번호 함께 찾기 → { tj: [...], ky: [...] } */
export async function findNumbers(title, artist) {
  const [tj, ky] = await Promise.all([findBrand('tj', title, artist), findBrand('ky', title, artist)]);
  return { tj, ky };
}
