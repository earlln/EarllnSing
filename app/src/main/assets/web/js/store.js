// 데이터 저장소: 곡 목록, 예약, 설정. 모두 기기(WebView localStorage)에만 저장된다.

import { uid } from './util.js';

const KEY = 'sing.state.v1';
const SCHEMA = 1;

export const DEFAULT_SETTINGS = {
  showScore: true,          // 곡이 끝나면 점수 화면 표시 (재미용)
  originalMode: 'mix',      // 'mix' = 반주+원곡 같이, 'solo' = 원곡만
  originalVolume: 100,
  mrVolume: 100,
  autoNext: true,           // 예약곡 자동 시작
  autoHideControls: true,
  viewMode: 'both',         // 'both' 영상+가사, 'lyrics' 가사만, 'video' 영상만
  lyricColor: '#22d3ee',
  interludeMinGap: 7,       // 간주 점프로 인식할 최소 공백(초)
};

function emptyState() {
  return { schema: SCHEMA, songs: [], queue: [], nextNo: 1001, settings: { ...DEFAULT_SETTINGS } };
}

let state = load();
const listeners = new Set();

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
  const out = { ...base, ...s, settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) } };
  out.songs = (out.songs || []).map(normalizeSong);
  const ids = new Set(out.songs.map((x) => x.id));
  out.queue = (out.queue || []).filter((q) => ids.has(q.songId));
  out.nextNo = Math.max(out.nextNo || 1001, ...out.songs.map((x) => x.no + 1), 1001);
  return out;
}

function normalizeSong(s) {
  return {
    id: s.id || uid(),
    no: Number(s.no) || 0,
    title: s.title || '제목 없음',
    artist: s.artist || '',
    mrId: s.mrId || '',
    origId: s.origId || '',
    origOffset: Number(s.origOffset) || 0,   // 원곡 시간 = 반주 시간 + origOffset
    lyrics: s.lyrics || '',
    lyricsOffset: Number(s.lyricsOffset) || 0, // 가사 미세 조정(초)
    lyricsFromOrig: !!s.lyricsFromOrig,          // 가사 타이밍이 원곡 기준이면 원곡 싱크(origOffset)를 함께 적용
    tempo: Number(s.tempo) || 1,
    fav: !!s.fav,
    playCount: Number(s.playCount) || 0,
    lastPlayed: Number(s.lastPlayed) || 0,
    addedAt: Number(s.addedAt) || Date.now(),
    memo: s.memo || '',
  };
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (e) {
    console.error('save failed', e);
  }
  listeners.forEach((fn) => fn(state));
}

export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export const getState = () => state;
export const settings = () => state.settings;

export function updateSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  save();
}

// ---------- 곡 ----------
export const songs = () => state.songs;
export const getSong = (id) => state.songs.find((s) => s.id === id) || null;
export const getSongByNo = (no) => state.songs.find((s) => s.no === Number(no)) || null;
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
  state.queue = state.queue.filter((q) => q.songId !== id);
  save();
}

export function markPlayed(id) {
  const s = getSong(id);
  if (!s) return;
  s.playCount += 1;
  s.lastPlayed = Date.now();
  save();
}

// ---------- 예약 ----------
export const queue = () => state.queue;

export function reserve(songId, priority = false) {
  const item = { qid: uid(), songId };
  if (priority) state.queue.unshift(item);
  else state.queue.push(item);
  save();
  return item;
}

export function cancelReservation(qid) {
  state.queue = state.queue.filter((q) => q.qid !== qid);
  save();
}

export function moveReservation(qid, delta) {
  const i = state.queue.findIndex((q) => q.qid === qid);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= state.queue.length) return;
  const [it] = state.queue.splice(i, 1);
  state.queue.splice(j, 0, it);
  save();
}

export function clearQueue() { state.queue = []; save(); }

/** 예약 맨 앞 곡을 꺼낸다 */
export function shiftQueue() {
  const it = state.queue.shift();
  save();
  return it ? getSong(it.songId) : null;
}

// ---------- 백업 ----------
export function exportJson() {
  return JSON.stringify({ app: 'sing-karaoke', exportedAt: new Date().toISOString(), ...state }, null, 2);
}

/** 가져오기. mode='merge'면 기존 곡에 없는 곡(반주 영상 기준)만 추가, 'replace'면 전체 교체 */
export function importJson(text, mode = 'merge') {
  const data = JSON.parse(text);
  if (!data || !Array.isArray(data.songs)) throw new Error('올바른 백업 파일이 아닙니다');
  if (mode === 'replace') {
    state = normalize(data);
    save();
    return state.songs.length;
  }
  let added = 0;
  for (const raw of data.songs) {
    if (raw.mrId && findByMr(raw.mrId)) continue;
    const s = normalizeSong({ ...raw, id: uid(), no: state.nextNo++ });
    state.songs.push(s);
    added++;
  }
  save();
  return added;
}
