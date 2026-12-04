// 메인 화면: 곡 목록/검색, 번호 입력, 예약, 곡 추가·편집, 설정, 공유 링크 처리

import { $, el, toast, fmtTime, parseYouTubeId, findYouTubeUrl, parseVideoTitle, debounce } from './util.js';
import { matches } from './hangul.js';
import * as store from './store.js';
import { hasTimestamps, plainLines } from './lrc.js';
import { httpGetJson, openExternal, saveFile, readClipboard, isNative, notifyReady } from './bridge.js';
import { KaraokePlayer } from './player.js';

export const APP_VERSION = '1.0.2';

const ui = {
  tab: 'all',
  query: '',
  artist: null,
};

let player;

// ---------- 모달 ----------
const modalStack = [];

function openModal(title, body, { actions = [], className = '', onClose } = {}) {
  const box = el(`div.modal${className ? '.' + className : ''}`, { onclick: (e) => e.stopPropagation() }, [
    el('div.modal-head', {}, [
      el('div.modal-title', {}, title),
      el('button.icon-btn', { type: 'button', onclick: () => closeModal(), 'aria-label': '닫기' }, '✕'),
    ]),
    el('div.modal-body', {}, body),
    actions.length ? el('div.modal-actions', {}, actions) : null,
  ]);
  const backdrop = el('div.backdrop', { onclick: () => closeModal() }, [box]);
  document.body.append(backdrop);
  const entry = { backdrop, onClose };
  modalStack.push(entry);
  requestAnimationFrame(() => backdrop.classList.add('show'));
  return { close: () => closeModal(entry), box };
}

function closeModal(entry) {
  const e = entry || modalStack[modalStack.length - 1];
  if (!e) return false;
  const i = modalStack.indexOf(e);
  if (i < 0) return false;
  modalStack.splice(i, 1);
  e.backdrop.remove();
  e.onClose && e.onClose();
  return true;
}

function confirmDialog(message, okLabel = '확인') {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const m = openModal('확인', [el('p', {}, message)], {
      actions: [
        el('button.btn', { type: 'button', onclick: () => finish(false) }, '취소'),
        el('button.btn.primary', { type: 'button', onclick: () => finish(true) }, okLabel),
      ],
      onClose: () => { if (!done) { done = true; resolve(false); } },
    });
  });
}

function chooseDialog(message, options) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const m = openModal('선택', [el('p', {}, message)], {
      actions: options.map((o) => el(`button.btn${o.primary ? '.primary' : ''}`, { type: 'button', onclick: () => finish(o.value) }, o.label)),
      onClose: () => { if (!done) { done = true; resolve(null); } },
    });
  });
}

// ---------- 곡 목록 ----------
function filteredSongs() {
  let list = store.songs().slice();
  const q = ui.query.trim();
  if (q) {
    list = list.filter((s) => String(s.no).startsWith(q) || matches(s.title, q) || matches(s.artist, q));
  }
  switch (ui.tab) {
    case 'fav': list = list.filter((s) => s.fav).sort((a, b) => a.no - b.no); break;
    case 'recent': list = list.filter((s) => s.lastPlayed).sort((a, b) => b.lastPlayed - a.lastPlayed).slice(0, 50); break;
    case 'popular': list = list.filter((s) => s.playCount).sort((a, b) => b.playCount - a.playCount || a.no - b.no).slice(0, 50); break;
    case 'new': list = list.sort((a, b) => b.addedAt - a.addedAt).slice(0, 50); break;
    case 'artist':
      if (ui.artist != null) list = list.filter((s) => (s.artist || '(가수 미입력)') === ui.artist).sort((a, b) => a.title.localeCompare(b.title, 'ko'));
      break;
    default: list.sort((a, b) => a.no - b.no);
  }
  return list;
}

function render() {
  const listEl = $('#song-list');
  listEl.innerHTML = '';
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === ui.tab));

  if (!store.songs().length) {
    listEl.append(el('div.empty', {}, [
      el('div.empty-icon', {}, '🎤'),
      el('h2', {}, '아직 곡이 없습니다'),
      el('p', {}, '유튜브 앱에서 노래방(MR) 영상을 열고 [공유] → [EarllnSing]을 누르거나,'),
      el('p', {}, '아래 버튼으로 유튜브 링크를 붙여넣어 곡을 추가하세요.'),
      el('button.btn.primary', { type: 'button', onclick: () => openEditor(null) }, '＋ 곡 추가'),
    ]));
    renderBottom();
    return;
  }

  if (ui.tab === 'artist' && ui.artist == null) {
    const groups = new Map();
    for (const s of filteredSongs()) {
      const a = s.artist || '(가수 미입력)';
      groups.set(a, (groups.get(a) || 0) + 1);
    }
    const names = [...groups.keys()].sort((a, b) => a.localeCompare(b, 'ko'));
    if (!names.length) listEl.append(el('div.empty-small', {}, '검색 결과가 없습니다'));
    for (const name of names) {
      listEl.append(el('div.artist-row', { onclick: () => { ui.artist = name; render(); } }, [
        el('span.artist-name', {}, name), el('span.artist-count', {}, `${groups.get(name)}곡 ›`),
      ]));
    }
    renderBottom();
    return;
  }

  if (ui.tab === 'artist' && ui.artist != null) {
    listEl.append(el('div.artist-head', {}, [
      el('button.btn.sm', { type: 'button', onclick: () => { ui.artist = null; render(); } }, '‹ 가수 목록'),
      el('h3', {}, ui.artist),
    ]));
  }

  const list = filteredSongs();
  if (!list.length) listEl.append(el('div.empty-small', {}, ui.tab === 'fav' ? '애창곡이 없습니다. 곡의 ☆를 눌러 추가하세요.' : '검색 결과가 없습니다'));
  for (const s of list) listEl.append(songRow(s));
  renderBottom();
}

function songRow(s) {
  const queued = store.queue().filter((q) => q.songId === s.id).length;
  return el('div.song-row', { onclick: () => songActions(s) }, [
    el('div.song-no', {}, String(s.no)),
    el('img.thumb', { src: `https://i.ytimg.com/vi/${s.mrId}/mqdefault.jpg`, loading: 'lazy', alt: '' }),
    el('div.song-info', {}, [
      el('div.song-title', {}, s.title),
      el('div.song-artist', {}, [
        s.artist || '가수 미입력',
        s.origId ? el('span.tag', {}, '원곡') : null,
        hasTimestamps(s.lyrics) ? el('span.tag', {}, '가사') : (s.lyrics ? el('span.tag.dim', {}, '가사(타이밍 없음)') : null),
        queued ? el('span.tag.hot', {}, `예약 ${queued}`) : null,
      ]),
    ]),
    el('button.star', { type: 'button', onclick: (e) => { e.stopPropagation(); store.updateSong(s.id, { fav: !s.fav }); render(); } }, s.fav ? '★' : '☆'),
    el('button.btn.sm.primary', { type: 'button', onclick: (e) => { e.stopPropagation(); reserve(s, false); } }, '예약'),
  ]);
}

function songActions(s) {
  const m = openModal(`${s.no}  ${s.title}`, [
    el('div.sheet', {}, [
      el('div.sheet-sub', {}, s.artist || '가수 미입력'),
      sheetBtn('▶ 바로 부르기', () => { m.close(); startSong(s); }),
      sheetBtn('＋ 예약', () => { m.close(); reserve(s, false); }),
      sheetBtn('⤒ 우선 예약 (맨 앞에)', () => { m.close(); reserve(s, true); }),
      sheetBtn(s.fav ? '★ 애창곡 해제' : '☆ 애창곡 등록', () => { store.updateSong(s.id, { fav: !s.fav }); m.close(); render(); }),
      sheetBtn('✏ 편집 (원곡·가사·제목)', () => { m.close(); openEditor(s); }),
      sheetBtn('🔗 유튜브에서 보기', () => openExternal(`https://www.youtube.com/watch?v=${s.mrId}`)),
      sheetBtn('🗑 삭제', async () => {
        if (await confirmDialog(`"${s.title}"을(를) 삭제할까요?`, '삭제')) { store.deleteSong(s.id); m.close(); render(); toast('삭제했습니다'); }
      }, 'danger'),
      el('div.sheet-meta', {}, `부른 횟수 ${s.playCount}회` + (s.lastPlayed ? ` · 최근 ${new Date(s.lastPlayed).toLocaleDateString('ko-KR')}` : '')),
    ]),
  ]);
}

const sheetBtn = (label, fn, cls = '') => el(`button.sheet-btn${cls ? '.' + cls : ''}`, { type: 'button', onclick: fn }, label);

function renderBottom() {
  const q = store.queue();
  $('#queue-count').textContent = q.length ? String(q.length) : '';
  $('#queue-count').classList.toggle('hidden', !q.length);
  const startBtn = $('#start-btn');
  startBtn.disabled = !q.length;
  startBtn.textContent = q.length ? `▶ 시작 (예약 ${q.length}곡)` : '▶ 시작';
  if (player && player.isOpen()) player.renderNext();
}

// ---------- 예약/재생 ----------
function reserve(song, priority) {
  store.reserve(song.id, priority);
  toast(`${priority ? '우선 예약' : '예약'}: ${song.no} ${song.title}`);
  render();
}

function startSong(song) {
  closeAllModals();
  player.open(song);
}

function startFromQueue() {
  const s = store.shiftQueue();
  if (s) startSong(s);
  render();
}

function closeAllModals() {
  while (modalStack.length) closeModal();
}

function onSongFinished({ cancelled }) {
  const s = store.settings();
  if (s.autoNext && store.queue().length) {
    const next = store.shiftQueue();
    render();
    toast(`다음 곡: ${next.no} ${next.title}`);
    player.open(next);
    return;
  }
  if (!cancelled) player.close();
  render();
}

// ---------- 번호 입력 (리모콘 키패드) ----------
function openKeypad() {
  let num = '';
  const display = el('div.kp-display', {}, '');
  const match = el('div.kp-match', {}, '곡 번호를 입력하세요');
  const update = () => {
    display.textContent = num || '____';
    const s = num ? store.getSongByNo(num) : null;
    match.textContent = s ? `${s.title} - ${s.artist || ''}` : num ? '없는 번호입니다' : '곡 번호를 입력하세요';
    match.classList.toggle('found', !!s);
  };
  const press = (d) => { if (num.length < 6) num += d; update(); };
  const keys = el('div.kp-grid', {}, [
    ...'123456789'.split('').map((d) => el('button.kp', { type: 'button', onclick: () => press(d) }, d)),
    el('button.kp.fn', { type: 'button', onclick: () => { num = ''; update(); } }, 'C'),
    el('button.kp', { type: 'button', onclick: () => press('0') }, '0'),
    el('button.kp.fn', { type: 'button', onclick: () => { num = num.slice(0, -1); update(); } }, '←'),
  ]);
  const act = (priority, now) => () => {
    const s = store.getSongByNo(num);
    if (!s) { toast('없는 번호입니다'); return; }
    if (now) { m.close(); startSong(s); return; }
    reserve(s, priority);
    num = '';
    update();
  };
  const m = openModal('번호 예약', [display, match, keys], {
    className: 'keypad',
    actions: [
      el('button.btn', { type: 'button', onclick: act(true, false) }, '우선예약'),
      el('button.btn.primary', { type: 'button', onclick: act(false, false) }, '예약'),
      player.isOpen() ? null : el('button.btn.accent', { type: 'button', onclick: act(false, true) }, '바로 시작'),
    ].filter(Boolean),
  });
  update();
}

// ---------- 예약 목록 ----------
function openQueue() {
  const body = el('div.queue-list');
  const m = openModal('예약 목록', [body], {
    actions: [
      el('button.btn', { type: 'button', onclick: async () => { if (store.queue().length && await confirmDialog('예약을 모두 취소할까요?', '모두 취소')) { store.clearQueue(); draw(); render(); } } }, '모두 취소'),
      player.isOpen() ? null : el('button.btn.primary', { type: 'button', onclick: () => { m.close(); startFromQueue(); } }, '▶ 시작'),
    ].filter(Boolean),
  });
  function draw() {
    body.innerHTML = '';
    const q = store.queue();
    if (!q.length) { body.append(el('div.empty-small', {}, '예약된 곡이 없습니다')); return; }
    q.forEach((item, i) => {
      const s = store.getSong(item.songId);
      if (!s) return;
      body.append(el('div.q-row', {}, [
        el('span.q-idx', {}, String(i + 1)),
        el('div.q-info', {}, [el('div.song-title', {}, `${s.no}  ${s.title}`), el('div.song-artist', {}, s.artist || '')]),
        el('button.icon-btn', { type: 'button', onclick: () => { store.moveReservation(item.qid, -1); draw(); render(); }, disabled: i === 0 }, '▲'),
        el('button.icon-btn', { type: 'button', onclick: () => { store.moveReservation(item.qid, 1); draw(); render(); }, disabled: i === q.length - 1 }, '▼'),
        el('button.icon-btn.danger', { type: 'button', onclick: () => { store.cancelReservation(item.qid); draw(); render(); } }, '✕'),
      ]));
    });
  }
  draw();
}

// ---------- 곡 추가/편집 ----------
async function fetchVideoInfo(id) {
  const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}`;
  return httpGetJson(url); // { title, author_name, ... }
}

function openEditor(song, preset = {}) {
  const isNew = !song;
  const s = song || { title: '', artist: '', mrId: '', origId: '', origOffset: 0, lyrics: '', lyricsOffset: 0, lyricsFromOrig: false, memo: '' };
  const f = {
    mr: el('input.input', { type: 'url', placeholder: '반주(MR) 유튜브 링크', value: s.mrId ? `https://youtu.be/${s.mrId}` : '' }),
    title: el('input.input', { placeholder: '제목', value: s.title }),
    artist: el('input.input', { placeholder: '가수', value: s.artist }),
    orig: el('input.input', { type: 'url', placeholder: '원곡(가수 노래) 유튜브 링크 (선택)', value: s.origId ? `https://youtu.be/${s.origId}` : '' }),
    origOffset: el('input.input.num', { type: 'number', step: '0.1', value: String(s.origOffset || 0) }),
    lyrics: el('textarea.input.lyrics-input', { rows: '8', placeholder: '가사 (LRC 형식 [00:12.34]가사 또는 일반 가사)\n[가사 자동 찾기]를 누르면 인터넷에서 시간 정보가 있는 가사를 찾아 줍니다.' }),
    memo: el('input.input', { placeholder: '메모 (예: 키 낮춰서 부르기)', value: s.memo || '' }),
  };
  f.lyrics.value = s.lyrics || '';
  let lyricsFromOrig = !!s.lyricsFromOrig;
  const info = el('div.hint');
  const lyrInfo = el('div.hint');
  const updateLyrInfo = () => {
    const txt = f.lyrics.value;
    if (!txt.trim()) lyrInfo.textContent = '가사가 없으면 영상 속 가사(노래방 영상 자막)를 보면서 부르시면 됩니다.';
    else if (hasTimestamps(txt)) lyrInfo.textContent = lyricsFromOrig ? '✔ 시간 정보 있음 (원곡 기준 — 원곡 싱크를 맞추면 가사도 함께 맞춰집니다)' : '✔ 시간 정보 있음';
    else lyrInfo.textContent = `시간 정보가 없는 가사 ${plainLines(txt).length}줄 — 재생 화면 ⚙싱크 → [가사 탭 싱크]로 타이밍을 넣을 수 있습니다.`;
  };
  f.lyrics.addEventListener('input', () => { lyricsFromOrig = false; updateLyrInfo(); });
  updateLyrInfo();

  async function onMrChange() {
    const id = parseYouTubeId(f.mr.value);
    if (!id) { info.textContent = f.mr.value ? '유튜브 링크를 인식할 수 없습니다' : ''; return; }
    const dup = store.findByMr(id);
    if (dup && (!song || dup.id !== song.id)) info.textContent = `⚠ 이미 ${dup.no}번 "${dup.title}"으로 등록된 영상입니다`;
    else info.textContent = '영상 정보를 가져오는 중…';
    try {
      const v = await fetchVideoInfo(id);
      const parsed = parseVideoTitle(v.title, v.author_name);
      if (!f.title.value.trim()) f.title.value = parsed.title;
      if (!f.artist.value.trim()) f.artist.value = parsed.artist;
      if (!dup || (song && dup.id === song.id)) info.textContent = `영상: ${v.title}`;
    } catch (e) {
      if (!dup) info.textContent = '영상 제목을 가져오지 못했습니다. 제목/가수를 직접 입력해 주세요.';
    }
  }
  f.mr.addEventListener('change', onMrChange);

  const pasteBtn = (input, after) => el('button.btn.sm', {
    type: 'button',
    onclick: async () => {
      const t = await readClipboard();
      const url = findYouTubeUrl(t) || t;
      if (!parseYouTubeId(url)) { toast('클립보드에 유튜브 링크가 없습니다'); return; }
      input.value = url.trim();
      after && after();
    },
  }, '붙여넣기');

  const searchYouTube = (suffix) => {
    const q = `${f.artist.value} ${f.title.value} ${suffix}`.trim();
    if (!f.title.value.trim()) { toast('제목을 먼저 입력해 주세요'); return; }
    openExternal(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`);
    toast('유튜브에서 영상을 찾은 뒤 [공유] → [EarllnSing]을 누르면 이 칸에 들어갑니다', 4500);
  };

  const body = [
    el('label.lbl', {}, '반주(MR) 영상 *'),
    el('div.row', {}, [f.mr, pasteBtn(f.mr, onMrChange)]),
    info,
    el('div.row', {}, [el('button.btn.sm', { type: 'button', onclick: () => searchYouTube('노래방') }, '🔍 유튜브에서 반주 찾기')]),
    el('label.lbl', {}, '제목 / 가수'),
    el('div.row', {}, [f.title, el('button.icon-btn', { type: 'button', title: '제목과 가수 바꾸기', onclick: () => { const t = f.title.value; f.title.value = f.artist.value; f.artist.value = t; } }, '⇄'), f.artist]),
    el('label.lbl', {}, '원곡 (가수가 부른 노래)'),
    el('div.row', {}, [f.orig, pasteBtn(f.orig)]),
    el('div.row', {}, [
      el('button.btn.sm', { type: 'button', onclick: () => searchYouTube('') }, '🔍 유튜브에서 원곡 찾기'),
      el('span.lbl-inline', {}, '원곡 싱크(초)'), f.origOffset,
    ]),
    el('div.hint', {}, '원곡 싱크: 반주 0초일 때 원곡이 몇 초 지점인지. 재생 화면의 ⚙싱크에서 들으면서 맞추는 게 편합니다.'),
    el('label.lbl', {}, '가사'),
    el('div.row', {}, [
      el('button.btn.sm.accent', { type: 'button', onclick: () => findLyrics() }, '🔎 가사 자동 찾기'),
      el('button.btn.sm', { type: 'button', onclick: async () => { const t = await readClipboard(); if (t) { f.lyrics.value = t; lyricsFromOrig = false; updateLyrInfo(); } } }, '붙여넣기'),
      el('button.btn.sm', { type: 'button', onclick: () => { f.lyrics.value = ''; updateLyrInfo(); } }, '지우기'),
    ]),
    f.lyrics,
    lyrInfo,
    el('label.lbl', {}, '메모'),
    f.memo,
  ];

  async function findLyrics() {
    const title = f.title.value.trim();
    const artist = f.artist.value.trim();
    if (!title) { toast('제목을 먼저 입력해 주세요'); return; }
    lyrInfo.textContent = '가사를 찾는 중…';
    try {
      const base = 'https://lrclib.net/api/search?';
      let results = await httpGetJson(base + new URLSearchParams({ track_name: title, ...(artist ? { artist_name: artist } : {}) }));
      if (!results.length) results = await httpGetJson(base + new URLSearchParams({ q: `${title} ${artist}`.trim() }));
      if (!results.length && artist) results = await httpGetJson(base + new URLSearchParams({ track_name: title }));
      updateLyrInfo();
      if (!results.length) { toast('가사를 찾지 못했습니다. 직접 붙여넣어 주세요.', 3500); return; }
      results.sort((a, b) => (b.syncedLyrics ? 1 : 0) - (a.syncedLyrics ? 1 : 0));
      const pick = openModal('가사 선택', [
        el('div.hint', {}, '시간 정보(싱크)가 있는 가사를 고르면 색이 바뀌며 진행됩니다. 출처: LRCLIB'),
        ...results.slice(0, 15).map((r) => el('button.sheet-btn.lyr-result', {
          type: 'button',
          onclick: () => {
            f.lyrics.value = r.syncedLyrics || r.plainLyrics || '';
            lyricsFromOrig = !!r.syncedLyrics;
            updateLyrInfo();
            pick.close();
          },
        }, [
          el('div', {}, `${r.trackName} - ${r.artistName}`),
          el('div.small', {}, `${r.syncedLyrics ? '✔ 싱크 가사' : '가사만'} · ${fmtTime(r.duration)}${r.albumName ? ' · ' + r.albumName : ''}`),
          el('div.small.preview', {}, plainLines(r.syncedLyrics || r.plainLyrics || '').slice(0, 2).join(' / ')),
        ])),
      ]);
    } catch (e) {
      updateLyrInfo();
      toast('가사 검색 실패: ' + e.message, 3500);
    }
  }

  const save = async () => {
    const mrId = parseYouTubeId(f.mr.value);
    if (!mrId) { toast('반주(MR) 유튜브 링크를 넣어 주세요'); f.mr.focus(); return; }
    const origRaw = f.orig.value.trim();
    const origId = origRaw ? parseYouTubeId(origRaw) : '';
    if (origRaw && !origId) { toast('원곡 링크를 인식할 수 없습니다'); return; }
    const data = {
      mrId, origId: origId || '',
      title: f.title.value.trim() || '제목 없음',
      artist: f.artist.value.trim(),
      origOffset: Number(f.origOffset.value) || 0,
      lyrics: f.lyrics.value,
      lyricsFromOrig,
      memo: f.memo.value.trim(),
    };
    if (isNew) {
      const dup = store.findByMr(mrId);
      if (dup && !(await confirmDialog(`이미 ${dup.no}번으로 등록된 영상입니다. 그래도 추가할까요?`, '추가'))) return;
      const created = store.addSong(data);
      toast(`${created.no}번으로 추가했습니다`);
    } else {
      store.updateSong(song.id, data);
      toast('저장했습니다');
      if (player.isOpen() && player.song && player.song.id === song.id) player.refreshSong();
    }
    m.close();
    render();
  };

  const m = openModal(isNew ? '곡 추가' : `${song.no}번 편집`, body, {
    className: 'editor',
    actions: [
      el('button.btn', { type: 'button', onclick: () => m.close() }, '취소'),
      el('button.btn.primary', { type: 'button', onclick: save }, '저장'),
    ],
    onClose: () => { if (currentEditor && currentEditor.m === m) currentEditor = null; },
  });
  currentEditor = { m, f, onMrChange };

  if (preset.mr) { f.mr.value = preset.mr; onMrChange(); }
  if (preset.orig) f.orig.value = preset.orig;
}

let currentEditor = null;

// ---------- 공유받은 링크 / 클립보드 ----------
async function handleSharedText(text) {
  const url = findYouTubeUrl(text) || text;
  const id = parseYouTubeId(url);
  if (!id) { toast('유튜브 링크가 아닙니다'); return; }
  const link = `https://youtu.be/${id}`;
  if (currentEditor) {
    const which = await chooseDialog('받은 링크를 어디에 넣을까요?', [
      { label: '반주(MR)', value: 'mr' },
      { label: '원곡', value: 'orig', primary: true },
    ]);
    if (which === 'mr') { currentEditor.f.mr.value = link; currentEditor.onMrChange(); }
    else if (which === 'orig') currentEditor.f.orig.value = link;
    return;
  }
  const dup = store.findByMr(id);
  if (dup) {
    const act = await chooseDialog(`이미 등록된 곡입니다: ${dup.no} ${dup.title}`, [
      { label: '편집', value: 'edit' },
      { label: '예약', value: 'reserve', primary: true },
    ]);
    if (act === 'edit') openEditor(dup);
    else if (act === 'reserve') reserve(dup, false);
    return;
  }
  openEditor(null, { mr: link });
}

let lastClipOffered = localStorage.getItem('sing.lastClip') || '';
async function checkClipboard() {
  if (!isNative() || currentEditor || player.isOpen()) return;
  const t = await readClipboard();
  const url = findYouTubeUrl(t);
  const id = url && parseYouTubeId(url);
  if (!id || id === lastClipOffered || store.findByMr(id)) return;
  lastClipOffered = id;
  localStorage.setItem('sing.lastClip', id);
  const bar = $('#clip-bar');
  bar.innerHTML = '';
  bar.append(
    el('span', {}, '복사한 유튜브 링크를 곡으로 추가할까요?'),
    el('button.btn.sm.primary', { type: 'button', onclick: () => { bar.classList.add('hidden'); openEditor(null, { mr: `https://youtu.be/${id}` }); } }, '추가'),
    el('button.icon-btn', { type: 'button', onclick: () => bar.classList.add('hidden') }, '✕'),
  );
  bar.classList.remove('hidden');
  setTimeout(() => bar.classList.add('hidden'), 10000);
}

// ---------- 설정 ----------
function openSettings() {
  const st = store.settings();
  const toggle = (key, label, desc) => {
    const input = el('input', { type: 'checkbox' });
    input.checked = !!st[key];
    input.addEventListener('change', () => store.updateSettings({ [key]: input.checked }));
    return el('label.set-row', {}, [el('div', {}, [el('div', {}, label), desc ? el('div.small', {}, desc) : null]), input]);
  };
  const colors = ['#22d3ee', '#f472b6', '#facc15', '#4ade80', '#a78bfa', '#fb923c'];
  const colorRow = el('div.color-row', {}, colors.map((c) => el('button.swatch', {
    type: 'button', style: { background: c }, 'data-on': st.lyricColor === c ? '1' : null,
    onclick: (e) => { store.updateSettings({ lyricColor: c }); colorRow.querySelectorAll('.swatch').forEach((b) => b.removeAttribute('data-on')); e.currentTarget.setAttribute('data-on', '1'); },
  })));
  const modeSel = el('select.input', {}, [
    el('option', { value: 'mix' }, '반주 + 원곡 같이 듣기'),
    el('option', { value: 'solo' }, '원곡만 듣기 (반주 끄기)'),
  ]);
  modeSel.value = st.originalMode;
  modeSel.addEventListener('change', () => store.updateSettings({ originalMode: modeSel.value }));

  const fileInput = el('input', { type: 'file', accept: 'application/json,.json,text/plain', style: { display: 'none' } });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const mode = await chooseDialog('가져오는 방법을 고르세요', [
        { label: '기존 곡에 추가', value: 'merge', primary: true },
        { label: '전체 바꾸기', value: 'replace' },
      ]);
      if (!mode) return;
      if (mode === 'replace' && !(await confirmDialog('지금 있는 곡이 모두 백업 파일 내용으로 바뀝니다. 계속할까요?', '바꾸기'))) return;
      const n = store.importJson(text, mode);
      toast(mode === 'replace' ? `${n}곡으로 바꿨습니다` : `${n}곡을 추가했습니다`);
      render();
    } catch (e) {
      toast('가져오기 실패: ' + e.message, 3500);
    } finally {
      fileInput.value = '';
    }
  });

  openModal('설정', [
    el('div.set-section', {}, '재생'),
    toggle('autoNext', '예약곡 자동 시작', '곡이 끝나면 다음 예약곡을 바로 시작합니다'),
    toggle('showScore', '점수 보기', '곡이 끝나면 점수를 보여줍니다 (마이크를 쓰지 않는 재미용 점수)'),
    toggle('autoHideControls', '리모콘 버튼 자동 숨김', '5초 동안 조작하지 않으면 숨깁니다. 화면을 누르면 다시 나옵니다'),
    el('label.lbl', {}, '원곡 버튼을 눌렀을 때'),
    modeSel,
    el('label.lbl', {}, '가사 색'),
    colorRow,
    el('div.set-section', {}, '백업'),
    el('div.hint', {}, '곡 목록은 이 휴대폰에만 저장됩니다. 앱을 지우면 사라지니 가끔 백업해 두세요.'),
    el('div.row', {}, [
      el('button.btn', { type: 'button', onclick: () => saveFile(`sing-backup-${new Date().toISOString().slice(0, 10)}.json`, store.exportJson()) }, '⬇ 백업 파일 저장'),
      el('button.btn', { type: 'button', onclick: () => fileInput.click() }, '⬆ 백업 불러오기'),
      fileInput,
    ]),
    el('div.set-section', {}, '정보'),
    el('div.small', {}, `EarllnSing v${APP_VERSION} · 곡 ${store.songs().length}개`),
    el('div.small', {}, '영상은 유튜브 공식 플레이어로 재생됩니다. 가사 검색: LRCLIB (lrclib.net)'),
  ]);
}

// ---------- 뒤로가기 (안드로이드) ----------
window.singHandleBack = () => {
  if (closeModal()) return true;
  if (player.handleBack()) { render(); return true; }
  if (ui.tab === 'artist' && ui.artist != null) { ui.artist = null; render(); return true; }
  if (ui.query) { ui.query = ''; $('#search').value = ''; render(); return true; }
  return false;
};

// 네이티브에서 공유받은 텍스트 전달
window.singOnShared = (text) => handleSharedText(text);

// ---------- 시작 ----------
function init() {
  player = new KaraokePlayer($('#player'), {
    onFinished: onSongFinished,
    onRequestKeypad: openKeypad,
    onRequestQueue: openQueue,
    onEditSong: (s) => openEditor(store.getSong(s.id)),
  });

  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
    ui.tab = t.dataset.tab;
    ui.artist = null;
    render();
  }));
  const search = $('#search');
  search.addEventListener('input', debounce(() => { ui.query = search.value; render(); }, 120));
  $('#btn-add').addEventListener('click', () => openEditor(null));
  $('#btn-keypad').addEventListener('click', openKeypad);
  $('#btn-queue').addEventListener('click', openQueue);
  $('#btn-settings').addEventListener('click', openSettings);
  $('#start-btn').addEventListener('click', startFromQueue);

  render();

  // 네이티브가 페이지 로딩 전에 받은 공유 링크가 있으면 보내 달라고 알린다
  notifyReady();
  window.addEventListener('focus', () => setTimeout(checkClipboard, 300));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(checkClipboard, 300); });
  setTimeout(checkClipboard, 800);
}

init();
