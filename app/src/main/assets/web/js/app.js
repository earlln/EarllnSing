// 메인 화면: 곡 목록/검색, 곡 추가·편집(노래방 번호 자동 찾기), 설정, 공유 링크 처리

import { $, el, toast, parseYouTubeId, findYouTubeUrl, parseVideoTitle, debounce } from './util.js';
import { matches } from './hangul.js';
import * as store from './store.js';
import * as yt from './youtube.js';
import { findNumbers, numbersFromTitle } from './numbers.js';
import { openExternal, saveFile, readClipboard, isNative, notifyReady } from './bridge.js';
import { KaraokePlayer } from './player.js';
import { startThemeClock, refreshTheme, todaySunText } from './theme.js';

export const APP_VERSION = '1.10.0';

const ui = { tab: 'all', query: '', artist: null };
let player;

// ---------- 모달 ----------
const modalStack = [];

function openModal(title, body, { actions = [], className = '', onClose } = {}) {
  const box = el(`div.modal${className ? '.' + className : ''}`, { onclick: (e) => e.stopPropagation() }, [
    el('div.modal-head', {}, [
      el('div.modal-title', {}, title),
      el('button.icon-btn', { type: 'button', onclick: () => closeModal(entry), 'aria-label': '닫기' }, '✕'),
    ]),
    el('div.modal-body', {}, body),
    actions.length ? el('div.modal-actions', {}, actions) : null,
  ]);
  const backdrop = el('div.backdrop', { onclick: () => closeModal(entry) }, [box]);
  const entry = { backdrop, onClose };
  document.body.append(backdrop);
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
function visibleSongs() {
  let list = store.songs().slice();
  const q = ui.query.trim();
  if (q) list = list.filter((s) => (/^\d+$/.test(q) && (s.tjNo.startsWith(q) || s.kyNo.startsWith(q))) || matches(s.title, q) || matches(s.artist, q));
  switch (ui.tab) {
    case 'fav': return list.filter((s) => s.fav).sort((a, b) => a.no - b.no);
    case 'recent': return list.filter((s) => s.lastPlayed).sort((a, b) => b.lastPlayed - a.lastPlayed).slice(0, 50);
    case 'artist':
      return ui.artist == null ? list : list.filter((s) => (s.artist || '(가수 미입력)') === ui.artist).sort((a, b) => a.title.localeCompare(b.title, 'ko'));
    default: return list.sort((a, b) => a.no - b.no);
  }
}

function render() {
  const listEl = $('#song-list');
  listEl.innerHTML = '';
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === ui.tab));
  const playAll = $('#play-all');

  if (!store.songs().length) {
    listEl.append(el('div.empty', {}, [
      el('div.empty-icon', {}, '🎤'),
      el('h2', {}, '아직 곡이 없습니다'),
      el('p', {}, '유튜브 앱에서 노래를 열고 [공유] → [EarllnSing에 추가]를 누르거나,'),
      el('p', {}, '아래 버튼으로 유튜브 링크를 붙여넣으세요.'),
      el('button.btn.primary', { type: 'button', onclick: () => openEditor(null) }, '＋ 곡 추가'),
    ]));
    playAll.disabled = true;
    return;
  }

  if (ui.tab === 'artist' && ui.artist == null) {
    const groups = new Map();
    for (const s of visibleSongs()) {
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
    playAll.disabled = true;
    return;
  }

  if (ui.tab === 'artist') {
    listEl.append(el('div.artist-head', {}, [
      el('button.btn.sm', { type: 'button', onclick: () => { ui.artist = null; render(); } }, '‹ 가수 목록'),
      el('h3', {}, ui.artist),
    ]));
  }

  const list = visibleSongs();
  if (!list.length) listEl.append(el('div.empty-small', {}, ui.tab === 'fav' ? '애창곡이 없습니다. 곡의 ☆를 눌러 추가하세요.' : '곡이 없습니다'));
  list.forEach((s, i) => listEl.append(songRow(s, list, i)));
  playAll.disabled = !list.length;
}

function songRow(s, list, i) {
  return el('div.song-row', { onclick: () => play(list, i) }, [
    el('img.thumb', { src: `https://i.ytimg.com/vi/${s.mrId}/mqdefault.jpg`, loading: 'lazy', alt: '' }),
    el('div.song-info', {}, [
      el('div.song-title', {}, s.title),
      el('div.song-artist', {}, s.artist || '가수 미입력'),
      el('div.song-nums', {}, [
        el('span.num.tj', {}, ['TJ ', el('b', {}, s.tjNo || '－')]),
        el('span.num.ky', {}, ['금영 ', el('b', {}, s.kyNo || '－')]),
      ]),
    ]),
    el('button.star', { type: 'button', onclick: (e) => { e.stopPropagation(); store.updateSong(s.id, { fav: !s.fav }); render(); } }, s.fav ? '★' : '☆'),
    el('button.more', { type: 'button', onclick: (e) => { e.stopPropagation(); songMenu(s); } }, '⋯'),
  ]);
}

function songMenu(s) {
  const m = openModal(s.title, [
    el('div.sheet', {}, [
      el('div.sheet-sub', {}, s.artist || '가수 미입력'),
      sheetBtn('✏ 편집 (영상·번호 바꾸기)', () => { m.close(); openEditor(s); }),
      sheetBtn(s.fav ? '★ 애창곡 해제' : '☆ 애창곡 등록', () => { store.updateSong(s.id, { fav: !s.fav }); m.close(); render(); }),
      sheetBtn('🔗 유튜브 앱에서 보기', () => openExternal(`https://www.youtube.com/watch?v=${s.mrId}`)),
      sheetBtn('🗑 삭제', async () => {
        if (await confirmDialog(`"${s.title}"을(를) 삭제할까요?`, '삭제')) { store.deleteSong(s.id); m.close(); render(); toast('삭제했습니다'); }
      }, 'danger'),
      el('div.sheet-meta', {}, `부른 횟수 ${s.playCount}회` + (s.lastPlayed ? ` · 최근 ${new Date(s.lastPlayed).toLocaleDateString('ko-KR')}` : '')),
    ]),
  ]);
}

const sheetBtn = (label, fn, cls = '') => el(`button.sheet-btn${cls ? '.' + cls : ''}`, { type: 'button', onclick: fn }, label);

function play(list, index) {
  while (modalStack.length) closeModal();
  player.playList(list.map((s) => s.id), index);
}

// ---------- 곡 추가/편집 ----------
let currentEditor = null;

/**
 * 곡 편집 화면.
 * 유튜브 링크 하나 → 영상 제목에서 제목·가수를 뽑고 → 태진·금영 번호를 자동으로 찾는다.
 */
function openEditor(song, preset = {}) {
  const isNew = !song;
  let video = song && song.mrId ? { id: song.mrId } : null;
  const f = {
    link: el('input.input', { type: 'url', placeholder: '유튜브 링크' }),
    title: el('input.input', { placeholder: '제목', value: song ? song.title : '' }),
    artist: el('input.input', { placeholder: '가수', value: song ? song.artist : '' }),
    tjNo: el('input.input.num', { type: 'tel', inputmode: 'numeric', placeholder: 'TJ 번호', value: song ? song.tjNo : '' }),
    kyNo: el('input.input.num', { type: 'tel', inputmode: 'numeric', placeholder: '금영 번호', value: song ? song.kyNo : '' }),
  };
  const status = el('div.hint');
  const numStatus = el('div.hint');
  const card = el('div.vcard');
  const numTouched = { tj: false, ky: false };
  f.tjNo.addEventListener('input', () => { numTouched.tj = true; });
  f.kyNo.addEventListener('input', () => { numTouched.ky = true; });

  async function drawVideo() {
    const v = video;
    card.innerHTML = '';
    if (!v) { card.append(el('div.vcard-empty', {}, '유튜브 영상이 필요합니다')); return; }
    const vt = el('div.vtitle', {}, v.title || '영상 정보 불러오는 중…');
    const vc = el('div.small', {}, v.channel || '');
    card.append(el('img.vthumb', { src: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`, alt: '' }), el('div.vinfo', {}, [vt, vc]));
    if (!v.title && !v.error) {
      try { Object.assign(v, await yt.videoInfo(v.id)); } catch (e) { v.error = e.message; }
    }
    if (video !== v) return;
    vt.textContent = v.title || v.error || `영상 ${v.id}`;
    vc.textContent = v.channel || '';
  }

  /** 노래방 번호 자동 찾기. manual=true면 이미 있는 번호도 덮어쓴다 */
  async function autoNumbers(manual) {
    const title = f.title.value.trim();
    const artist = f.artist.value.trim();
    // 노래방 영상 제목 속 번호 (예: 금영 "(KY.46406)")
    const fromTitle = numbersFromTitle(video && video.title);
    if (fromTitle.ky && (manual || !f.kyNo.value)) f.kyNo.value = fromTitle.ky;
    if (fromTitle.tj && (manual || !f.tjNo.value)) f.tjNo.value = fromTitle.tj;
    if (!title) { if (manual) toast('제목을 먼저 입력해 주세요'); return; }
    numStatus.textContent = '노래방 번호를 찾는 중…';
    const r = await findNumbers(title, artist);
    const lines = [];
    for (const [key, input, label] of [['tj', f.tjNo, '태진'], ['ky', f.kyNo, '금영']]) {
      const best = r[key][0];
      if (best && (manual || (!input.value && !numTouched[key]))) input.value = best.no;
      lines.push(best ? `${label} ${best.no}: ${best.title} - ${best.singer}` : `${label}: 못 찾음`);
    }
    numStatus.textContent = lines.join(' · ') + ' (틀리면 직접 고쳐 주세요)';
  }

  function searchNumberWeb(brand) {
    const q = `${f.title.value} ${f.artist.value} ${brand} 노래방 번호`.trim();
    openExternal(`https://search.naver.com/search.naver?query=${encodeURIComponent(q)}`);
  }

  function searchOnYouTube() {
    const q = `${f.artist.value} ${f.title.value}`.trim();
    if (!q) { toast('제목을 먼저 입력해 주세요'); return; }
    openExternal(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`);
    toast('영상을 찾은 뒤 [공유] → [EarllnSing에 추가]를 누르면 여기에 들어갑니다', 4500);
  }

  /** 링크 → 영상 정보 → 제목/가수 → 번호 */
  async function handleLink(text) {
    const id = parseYouTubeId(findYouTubeUrl(text) || text);
    if (!id) { status.textContent = text ? '유튜브 링크를 인식할 수 없습니다' : ''; return; }
    f.link.value = '';
    const v = { id };
    video = v;
    status.textContent = '영상 정보를 가져오는 중…';
    await drawVideo();
    if (video !== v) return;
    if (v.title) {
      const parsed = parseVideoTitle(v.title, v.channel);
      if (!f.title.value.trim() || isNew) f.title.value = parsed.title;
      if (!f.artist.value.trim() || isNew) f.artist.value = parsed.artist;
      status.textContent = '제목과 가수를 영상 제목에서 가져왔습니다. 다르면 고쳐 주세요.';
    } else {
      status.textContent = '영상 정보를 가져오지 못했습니다. 제목과 가수를 직접 입력해 주세요.';
    }
    const dup = store.findByMr(id);
    if (dup && (!song || dup.id !== song.id)) status.textContent = `⚠ 이미 등록된 영상입니다: ${dup.title}`;
    autoNumbers(false);
  }

  f.link.addEventListener('change', () => handleLink(f.link.value));
  // 제목/가수를 고치면 비어 있는 번호를 다시 찾는다
  const refindNumbers = () => { if ((!f.tjNo.value && !numTouched.tj) || (!f.kyNo.value && !numTouched.ky)) autoNumbers(false); };
  f.title.addEventListener('change', refindNumbers);
  f.artist.addEventListener('change', refindNumbers);

  const body = [
    el('label.lbl', {}, '유튜브 영상'),
    card,
    el('div.row', {}, [f.link, el('button.btn.sm', { type: 'button', onclick: async () => handleLink(await readClipboard()) }, '붙여넣기')]),
    el('div.row', {}, [el('button.btn.sm', { type: 'button', onclick: searchOnYouTube }, '유튜브에서 찾기')]),
    status,
    el('label.lbl', {}, '제목 / 가수'),
    el('div.row', {}, [f.title, el('button.icon-btn', { type: 'button', title: '제목과 가수 바꾸기', onclick: () => { const t = f.title.value; f.title.value = f.artist.value; f.artist.value = t; } }, '⇄'), f.artist]),
    el('label.lbl', {}, '노래방 번호'),
    el('div.row', {}, [el('span.lbl-inline', {}, '태진'), f.tjNo, el('span.lbl-inline', {}, '금영'), f.kyNo]),
    el('div.row', {}, [
      el('button.btn.sm', { type: 'button', onclick: () => autoNumbers(true) }, '🔢 번호 자동 찾기'),
      el('button.btn.sm', { type: 'button', onclick: () => searchNumberWeb('태진') }, '태진 검색'),
      el('button.btn.sm', { type: 'button', onclick: () => searchNumberWeb('금영') }, '금영 검색'),
    ]),
    numStatus,
  ];

  const save = async () => {
    if (!video) { toast('유튜브 영상을 넣어 주세요'); return; }
    const data = {
      mrId: video.id,
      title: f.title.value.trim() || video.title || '제목 없음',
      artist: f.artist.value.trim(),
      tjNo: f.tjNo.value.replace(/\D/g, ''),
      kyNo: f.kyNo.value.replace(/\D/g, ''),
    };
    if (isNew) {
      const dup = store.findByMr(data.mrId);
      if (dup && !(await confirmDialog(`이미 등록된 영상입니다 (${dup.title}). 그래도 추가할까요?`, '추가'))) return;
      store.addSong(data);
      toast('추가했습니다');
    } else {
      store.updateSong(song.id, data);
      toast('저장했습니다');
      if (player.isOpen() && player.song && player.song.id === song.id) player.refreshSong();
    }
    m.close();
    render();
  };

  const m = openModal(isNew ? '곡 추가' : '곡 편집', body, {
    className: 'editor',
    actions: [
      el('button.btn', { type: 'button', onclick: () => m.close() }, '취소'),
      el('button.btn.primary', { type: 'button', onclick: save }, '저장'),
    ],
    onClose: () => { if (currentEditor && currentEditor.m === m) currentEditor = null; },
  });
  currentEditor = { m, handleLink };

  drawVideo();
  if (preset.link) handleLink(preset.link);
}

// ---------- 공유받은 링크 / 클립보드 ----------
async function handleSharedText(text) {
  const id = parseYouTubeId(findYouTubeUrl(text) || text);
  if (!id) { toast('유튜브 링크가 아닙니다'); return; }
  if (currentEditor) { currentEditor.handleLink(`https://youtu.be/${id}`); return; }
  const dup = store.findByMr(id);
  if (dup) {
    const act = await chooseDialog(`이미 등록된 곡입니다: ${dup.title}`, [
      { label: '편집', value: 'edit' },
      { label: '▶ 재생', value: 'play', primary: true },
    ]);
    if (act === 'edit') openEditor(dup);
    else if (act === 'play') play([dup], 0);
    return;
  }
  openEditor(null, { link: `https://youtu.be/${id}` });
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
    el('span', {}, '복사한 유튜브 링크로 곡을 추가할까요?'),
    el('button.btn.sm.primary', { type: 'button', onclick: () => { bar.classList.add('hidden'); openEditor(null, { link: `https://youtu.be/${id}` }); } }, '추가'),
    el('button.icon-btn', { type: 'button', onclick: () => bar.classList.add('hidden') }, '✕'),
  );
  bar.classList.remove('hidden');
  setTimeout(() => bar.classList.add('hidden'), 10000);
}

// ---------- 노래방 번호 한꺼번에 찾기 ----------
let filling = false;
async function fillMissingNumbers(button) {
  if (filling) return;
  const targets = store.songs().filter((s) => !s.tjNo || !s.kyNo);
  if (!targets.length) { toast('모든 곡에 번호가 있습니다'); return; }
  filling = true;
  const label = button.textContent;
  let found = 0;
  try {
    for (let i = 0; i < targets.length; i++) {
      const s = targets[i];
      button.textContent = `찾는 중… ${i + 1}/${targets.length}`;
      const r = await findNumbers(s.title, s.artist);
      const patch = {};
      if (!s.tjNo && r.tj[0]) patch.tjNo = r.tj[0].no;
      if (!s.kyNo && r.ky[0]) patch.kyNo = r.ky[0].no;
      if (Object.keys(patch).length) { store.updateSong(s.id, patch); found++; }
    }
    toast(`${targets.length}곡 중 ${found}곡의 번호를 찾았습니다. 곡 편집에서 확인해 주세요.`, 4000);
  } finally {
    filling = false;
    button.textContent = label;
    render();
  }
}

// ---------- 설정 ----------
function openSettings() {
  const st = store.settings();

  const repeatRow = el('div.seg', {}, [['none', '반복 안 함'], ['one', '한 곡 반복'], ['all', '전체 반복']].map(([v, label]) => el('button.seg-btn', {
    type: 'button', 'data-on': st.repeat === v ? '1' : null,
    onclick: (e) => {
      store.updateSettings({ repeat: v });
      repeatRow.querySelectorAll('.seg-btn').forEach((b) => b.removeAttribute('data-on'));
      e.currentTarget.setAttribute('data-on', '1');
    },
  }, label)));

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

  const themeRow = el('div.seg', {}, [['auto', '자동 (일출·일몰)'], ['light', '항상 밝게'], ['dark', '항상 어둡게']].map(([v, label]) => el('button.seg-btn', {
    type: 'button', 'data-on': (st.theme || 'auto') === v ? '1' : null,
    onclick: (e) => {
      store.updateSettings({ theme: v });
      refreshTheme();
      themeRow.querySelectorAll('.seg-btn').forEach((b) => b.removeAttribute('data-on'));
      e.currentTarget.setAttribute('data-on', '1');
    },
  }, label)));

  const muteRow = el('div.seg', {}, [[false, '보통 음량으로 시작'], [true, '줄인 음량으로 시작']].map(([v, label]) => el('button.seg-btn', {
    type: 'button', 'data-on': !!st.muteDefault === v ? '1' : null,
    onclick: (e) => {
      store.updateSettings({ muteDefault: v });
      muteRow.querySelectorAll('.seg-btn').forEach((b) => b.removeAttribute('data-on'));
      e.currentTarget.setAttribute('data-on', '1');
    },
  }, label)));

  const zoomRow = el('div.seg', {}, [[false, '원래 크기'], [true, '확대해서 시작']].map(([v, label]) => el('button.seg-btn', {
    type: 'button', 'data-on': !!st.zoomDefault === v ? '1' : null,
    onclick: (e) => {
      store.updateSettings({ zoomDefault: v });
      zoomRow.querySelectorAll('.seg-btn').forEach((b) => b.removeAttribute('data-on'));
      e.currentTarget.setAttribute('data-on', '1');
    },
  }, label)));

  // 음축소 음량: 0~90% 슬라이더 (5% 단위)
  const levelVal = el('span.range-val', {}, `${store.quietLevel()}%`);
  const levelInput = el('input.range', { type: 'range', min: '0', max: '90', step: '5', value: String(store.quietLevel()) });
  levelInput.addEventListener('input', () => {
    store.updateSettings({ quietLevel: Number(levelInput.value) });
    levelVal.textContent = `${levelInput.value}%`;
  });
  const levelRow = el('div.range-row', {}, [levelInput, levelVal]);

  const zoomInfo = el('span', {}, `확대 배율 ${store.zoomLevel().toFixed(1)}배`);
  const zoomReset = el('button.btn.sm', { type: 'button', onclick: () => { store.updateSettings({ zoomLevel: 1.35 }); zoomInfo.textContent = `확대 배율 ${store.zoomLevel().toFixed(1)}배`; toast('확대 배율을 처음 값으로 돌렸습니다'); } }, '배율 초기화');

  openModal('설정', [
    el('div.set-section', {}, '화면 (주간/야간)'),
    themeRow,
    el('div.hint', {}, `자동: 해가 떠 있는 동안 밝은 화면, 해가 지면 어두운 화면. ${todaySunText()}`),

    el('div.set-section', {}, '반복 재생'),
    repeatRow,
    el('div.hint', {}, '전체 반복: 재생을 시작한 목록(전체/애창곡/가수별 등)을 끝까지 재생한 뒤 처음부터 다시 재생합니다.'),

    el('div.set-section', {}, '음축소'),
    el('div.small', {}, '버튼을 누르면 줄어드는 음량 (0% = 소리 없음)'),
    levelRow,
    el('div.small', {}, '재생을 시작할 때'),
    muteRow,
    el('div.hint', {}, '재생 화면 오른쪽의 큰 🔊 버튼으로 언제든 바꿀 수 있습니다. 음량은 휴대폰(차량) 볼륨 기준의 비율입니다.'),

    el('div.set-section', {}, '재생 화면 크기'),
    zoomRow,
    el('div.row', {}, [zoomInfo, zoomReset]),
    el('div.hint', {}, '확대: 영상 속 가사가 크게 보이도록 화면을 키웁니다 (가장자리가 조금 잘립니다). 재생 화면에서 두 손가락으로 벌리거나 오므려 배율을 맞추면 기억합니다. 🔍 버튼은 원래 크기 ↔ 맞춘 배율.'),

    el('div.set-section', {}, '노래방 번호'),
    el('div.hint', {}, '번호가 비어 있는 곡의 태진·금영 번호를 한꺼번에 찾습니다. (비공식 번호 검색 서비스 사용)'),
    el('button.btn', { type: 'button', onclick: (e) => fillMissingNumbers(e.currentTarget) }, '🔢 빈 번호 모두 찾기'),

    el('div.set-section', {}, '백업'),
    el('div.hint', {}, '곡 목록은 이 휴대폰에만 저장됩니다. 앱을 지우면 사라지니 가끔 백업해 두세요.'),
    el('div.row', {}, [
      el('button.btn', { type: 'button', onclick: () => saveFile(`earllnsing-backup-${new Date().toISOString().slice(0, 10)}.json`, store.exportJson()) }, '⬇ 백업 파일 저장'),
      el('button.btn', { type: 'button', onclick: () => fileInput.click() }, '⬆ 백업 불러오기'),
      fileInput,
    ]),

    el('div.set-section', {}, '정보'),
    el('div.small', {}, `EarllnSing v${APP_VERSION} · 곡 ${store.songs().length}개`),
    el('div.small', {}, '영상은 유튜브 공식 플레이어로 재생됩니다.'),
    el('div.small.safety', {}, '⚠ 운전 중에는 화면을 보거나 조작하지 마세요. 정차 중에 조작하세요.'),
  ]);
}

// ---------- 뒤로가기 (안드로이드) ----------
window.singHandleBack = () => {
  if (closeModal()) return true;
  if (player.handleBack()) return true;
  if (ui.tab === 'artist' && ui.artist != null) { ui.artist = null; render(); return true; }
  if (ui.query) { ui.query = ''; $('#search').value = ''; render(); return true; }
  return false;
};

window.singOnShared = (text) => handleSharedText(text);

// ---------- 시작 ----------
function init() {
  startThemeClock();
  player = new KaraokePlayer($('#player'), {
    onClose: () => render(),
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
  $('#btn-settings').addEventListener('click', openSettings);
  $('#play-all').addEventListener('click', () => { const list = visibleSongs(); if (list.length) play(list, 0); });

  render();
  notifyReady();
  window.addEventListener('focus', () => setTimeout(checkClipboard, 300));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(checkClipboard, 300); });
  setTimeout(checkClipboard, 800);
}

init();
