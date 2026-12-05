// 유튜브 영상 정보 / 검색
// - API 키가 있으면 YouTube Data API v3 (공식) 사용
// - 없으면 영상 제목만 oEmbed 로 가져온다 (검색 불가)

import { httpGetJson } from './bridge.js';
import * as store from './store.js';

const API = 'https://www.googleapis.com/youtube/v3';

export const hasApiKey = () => !!(store.settings().ytApiKey || '').trim();

const KARAOKE_RE = /노래방|karaoke|반주|\bMR\b|\binst(?:rumental)?\b|TJ\s*미디어|TJ\s*Media|\[TJ|TJ노래방|\[KY|금영|KY\s*Karaoke|KY\.\d+|가라오케/i;
const TJ_RE = /TJ\s*노래방|TJ\s*Karaoke|\[TJ|TJ\s*Media|TJ미디어/i;
const KY_RE = /금영|KY\s*Karaoke|\[KY|KY\.\d+|KY ENTERTAINMENT/i;

/** 노래방(반주) 영상으로 보이는지 */
export function isKaraoke(title, channel = '') {
  return KARAOKE_RE.test(`${title} ${channel}`);
}

function parseIsoDuration(iso) {
  const m = String(iso || '').match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 0;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}

function decodeEntities(s) {
  const t = document.createElement('textarea');
  t.innerHTML = s;
  return t.value;
}

async function api(path, params) {
  const key = store.settings().ytApiKey.trim();
  const qs = new URLSearchParams({ ...params, key });
  try {
    return await httpGetJson(`${API}/${path}?${qs}`);
  } catch (e) {
    const msg = String(e.message || e);
    if (/403/.test(msg)) throw new Error('API 키가 거부되었습니다. 키 설정이나 하루 사용량을 확인해 주세요.');
    if (/400/.test(msg)) throw new Error('API 키가 올바르지 않습니다.');
    throw e;
  }
}

/** 영상 정보: { id, title, channel, duration } */
export async function videoInfo(id) {
  if (hasApiKey()) {
    const r = await api('videos', { part: 'snippet,contentDetails,status', id });
    const v = r.items && r.items[0];
    if (!v) throw new Error('영상을 찾을 수 없습니다 (삭제되었거나 비공개)');
    return {
      id,
      title: v.snippet.title,
      channel: v.snippet.channelTitle,
      duration: parseIsoDuration(v.contentDetails.duration),
      embeddable: v.status ? v.status.embeddable !== false : true,
    };
  }
  const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}`;
  const o = await httpGetJson(url);
  return { id, title: o.title, channel: o.author_name, duration: 0, embeddable: true };
}

/** 검색: [{ id, title, channel }] (앱에서 재생 가능한 영상만) */
export async function search(q, max = 10) {
  const r = await api('search', { part: 'snippet', type: 'video', videoEmbeddable: 'true', maxResults: String(max), q, regionCode: 'KR', relevanceLanguage: 'ko' });
  return (r.items || []).map((it) => ({
    id: it.id.videoId,
    title: decodeEntities(it.snippet.title),
    channel: decodeEntities(it.snippet.channelTitle),
  }));
}

const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_.,'"!?()[\]{}~·:]/g, '');

function matchScore(v, title, artist) {
  const t = norm(v.title);
  let s = 0;
  if (title && t.includes(norm(title))) s += 5;
  if (artist && (t.includes(norm(artist)) || norm(v.channel).includes(norm(artist)))) s += 3;
  return s;
}

/** 노래방(반주) 영상 후보. 점수 높은 순 */
export async function findKaraoke(title, artist) {
  const list = await search(`${artist} ${title} 노래방`.trim(), 10);
  return list
    .map((v) => {
      let s = matchScore(v, title, artist);
      const src = `${v.title} ${v.channel}`;
      if (isKaraoke(v.title, v.channel)) s += 10;
      if (TJ_RE.test(src)) s += 6;
      else if (KY_RE.test(src)) s += 5;
      return { ...v, score: s };
    })
    .filter((v) => isKaraoke(v.title, v.channel) && !/cover|커버|불러|부름|노래해|연습/i.test(v.title))
    .sort((a, b) => b.score - a.score);
}

/** 원곡(가수가 부른) 영상 후보. 점수 높은 순 */
export async function findOriginal(title, artist) {
  const list = await search(`${artist} ${title}`.trim(), 10);
  return list
    .map((v) => {
      let s = matchScore(v, title, artist);
      if (isKaraoke(v.title, v.channel)) s -= 30;
      if (/cover|커버|live|라이브|직캠|fancam|reaction|리액션|piano|피아노|guitar|기타|1시간|1 hour|교차편집|stage|무대|remix|sped|slowed|playlist|플레이리스트/i.test(v.title)) s -= 6;
      if (/\bM\/?V\b|official|audio|lyric|가사/i.test(v.title)) s += 3;
      if (/- Topic$/i.test(v.channel)) s += 4;
      return { ...v, score: s };
    })
    .filter((v) => v.score > -20)
    .sort((a, b) => b.score - a.score);
}
