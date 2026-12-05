// 데이터 저장소: 곡 목록과 설정. 모두 기기(WebView localStorage)에만 저장된다.

import { uid } from './util.js';

const KEY = 'sing.state.v1';
const SCHEMA = 2;

export const DEFAULT_SETTINGS = {
  repeat: 'all',     // 'none' 반복 안 함, 'one' 한 곡 반복, 'all' 전체 반복
  ytApiKey: '',      // 유튜브 Data API 키 (짝 영상 자동 찾기)
  theme: 'auto',     // 'auto' 일출·일몰에 따라, 'light' 항상 밝게, 'dark' 항상 어둡게
};

function emptyState() {
  return { schema: SCHEMA, songs: [], nextNo: 1001, settings: { ...DEFAULT_SETTINGS } };
}

let state = load();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return emptyState();
    return normalize(JSON.parse(raw));
  } catch (e) {
    console.error('load failed', e);
    return emptyState();
  }
}

function normalize(s) {
  const base = emptyState();
  const settings = { ...DEFAULT_SETTINGS };
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    if (s.settings && s.settings[k] != null) settings[k] = s.settings[k];
  }
  const out = { schema: SCHEMA, songs: (s.songs || []).map(normalizeSong), nextNo: s.nextNo || base.nextNo, settings };
  out.nextNo = Math.max(out.nextNo, ...out.songs.map((x) => x.no + 1), 1001);
  return out;
}

function normalizeSong(s) {
  return {
    id: s.id || uid(),
    no: Number(s.no) || 0,
    title: s.title || '제목 없음',
    artist: s.artist || '',
    mrId: s.mrId || '',                        // 노래방(반주) 영상
    origId: s.origId || '',                    // 원곡 영상
    origOffset: Number(s.origOffset) || 0,     // 원곡 시간 = 반주 시간 + origOffset
    tjNo: String(s.tjNo || '').replace(/\D/g, ''),   // 태진(TJ) 노래방 번호
    kyNo: String(s.kyNo || '').replace(/\D/g, ''),   // 금영 노래방 번호
    fav: !!s.fav,
    playCount: Number(s.playCount) || 0,
    lastPlayed: Number(s.lastPlayed) || 0,
    addedAt: Number(s.addedAt) || Date.now(),
  };
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (e) {
    console.error('save failed', e);
  }
}

export const settings = () => state.settings;

export function updateSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  save();
}

// ---------- 곡 ----------
export const songs = () => state.songs;
export const getSong = (id) => state.songs.find((s) => s.id === id) || null;
export const findByMr = (mrId) => state.songs.find((s) => s.mrId === mrId) || null;

export function addSong(data) {
  const song = normalizeSong({ ...data, id: uid(), no: state.nextNo++, addedAt: Date.now() });
  state.songs.push(song);
  save();
  return song;
}

export function updateSong(id, patch) {
  const s = getSong(id);
  if (!s) return null;
  Object.assign(s, patch);
  save();
  return s;
}

export function deleteSong(id) {
  state.songs = state.songs.filter((s) => s.id !== id);
  save();
}

export function markPlayed(id) {
  const s = getSong(id);
  if (!s) return;
  s.playCount += 1;
  s.lastPlayed = Date.now();
  save();
}

// ---------- 백업 ----------
export function exportJson() {
  // API 키는 백업 파일에 넣지 않는다
  const { ytApiKey, ...rest } = state.settings;
  return JSON.stringify({ app: 'earllnsing', exportedAt: new Date().toISOString(), ...state, settings: rest }, null, 2);
}

/** 가져오기. mode='merge'면 같은 반주 영상이 없는 곡만 추가, 'replace'면 곡 목록 전체 교체 */
export function importJson(text, mode = 'merge') {
  const data = JSON.parse(text);
  if (!data || !Array.isArray(data.songs)) throw new Error('올바른 백업 파일이 아닙니다');
  if (mode === 'replace') {
    const key = state.settings.ytApiKey;
    state = normalize(data);
    state.settings.ytApiKey = key;
    save();
    return state.songs.length;
  }
  let added = 0;
  for (const raw of data.songs) {
    if (raw.mrId && findByMr(raw.mrId)) continue;
    state.songs.push(normalizeSong({ ...raw, id: uid(), no: state.nextNo++ }));
    added++;
  }
  save();
  return added;
}
