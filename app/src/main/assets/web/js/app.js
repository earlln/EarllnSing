// 메인 화면: 곡 목록/검색, 곡 추가·편집(짝 영상 자동 찾기), 설정, 공유 링크 처리

import { $, el, toast, parseYouTubeId, findYouTubeUrl, parseVideoTitle, debounce } from './util.js';
import { matches } from './hangul.js';
import * as store from './store.js';
import * as yt from './youtube.js';
import { findNumbers, numbersFromTitle } from './numbers.js';
import { openExternal, saveFile, readClipboard, isNative, notifyReady } from './bridge.js';
import { KaraokePlayer } from './player.js';
import { startThemeClock, refreshTheme, todaySunText } from './theme.js';

export const APP_VERSION = '1.3.0';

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
      el('div.song-artist', {}, [
        s.artist || '가수 미입력',
        s.origId ? el('span.tag', {}, '🎤 원곡') : el('span.tag.dim', {}, '원곡 없음'),
      ]),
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
      sheetBtn('✏ 편집 (영상 바꾸기·원곡 넣기)', () => { m.close(); openEditor(s); }),
      sheetBtn(s.fav ? '★ 애창곡 해제' : '☆ 애창곡 등록', () => { store.updateSong(s.id, { fav: !s.fav }); m.close(); render(); }),
      sheetBtn('🔗 노래방 영상 유튜브에서 보기', () => openExternal(`https://www.youtube.com/watch?v=${s.mrId}`)),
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
 * 링크 하나를 넣으면 노래방 영상인지 원곡인지 판단해 자리에 넣고,
 * API 키가 있으면 나머지 짝 영상을 유튜브에서 자동으로 찾는다.
 */
function openEditor(song, preset = {}) {
  const isNew = !song;
  const st = {
    mr: song && song.mrId ? { id: song.mrId } : null,
    orig: song && song.origId ? { id: song.origId } : null,
  };
  const f = {
    link: el('input.input', { type: 'url', placeholder: '유튜브 링크 (노래방 영상 또는 원곡)' }),
    title: el('input.input', { placeholder: '제목', value: song ? song.title : '' }),
    artist: el('input.input', { placeholder: '가수', value: song ? song.artist : '' }),
    origOffset: el('input.input.num', { type: 'number', step: '0.1', value: String(song ? song.origOffset || 0 : 0) }),
    tjNo: el('input.input.num', { type: 'tel', inputmode: 'numeric', placeholder: 'TJ 번호', value: song ? song.tjNo : '' }),
    kyNo: el('input.input.num', { type: 'tel', inputmode: 'numeric', placeholder: '금영 번호', value: song ? song.kyNo : '' }),
  };
  const numStatus = el('div.hint');
  let numTouched = { tj: false, ky: false };
  f.tjNo.addEventListener('input', () => { numTouched.tj = true; });
  f.kyNo.addEventListener('input', () => { numTouched.ky = true; });

  /** 노래방 번호 자동 찾기. manual=true면 이미 있는 번호도 덮어쓴다 */
  async function autoNumbers(manual) {
    const title = f.title.value.trim();
    const artist = f.artist.value.trim();
    // 금영 영상 제목 속 번호
    const fromTitle = numbersFromTitle(st.mr && st.mr.title);
    if (fromTitle.ky && (manual || !f.kyNo.value)) f.kyNo.value = fromTitle.ky;
    if (fromTitle.tj && (manual || !f.tjNo.value)) f.tjNo.value = fromTitle.tj;
    if (!title) { if (manual) toast('제목을 먼저 입력해 주세요'); return; }
    numStatus.textContent = '노래방 번호를 찾는 중…';
    const r = await findNumbers(title, artist);
    const lines = [];
    for (const [key, input, label] of [['tj', f.tjNo, '태진'], ['ky', f.kyNo, '금영']]) {
      const best = r[key][0];
      if (best && (manual || (!input.value && !numTouched[key]))) input.value = best.no;
      if (best) lines.push(`${label} ${best.no}: ${best.title} - ${best.singer}`);
      else lines.push(`${label}: 못 찾음`);
    }
    numStatus.textContent = lines.join(' · ') + ' (틀리면 직접 고쳐 주세요)';
  }

  function searchNumberWeb(brand) {
    const q = `${f.title.value} ${f.artist.value} ${brand} 노래방 번호`.trim();
    openExternal(`https://search.naver.com/search.naver?query=${encodeURIComponent(q)}`);
  }
  const status = el('div.hint');
  const slots = {
    mr: makeSlot('mr', '🎵 노래방 영상 (반주 + 가사)', '노래방', yt.findKaraoke),
    orig: makeSlot('orig', '🎤 원곡 영상 (가수 노래)', '', yt.findOriginal),
  };

  function makeSlot(key, label, searchSuffix, finder) {
    const card = el('div.vcard');
    const cands = el('div.cands');
    const warn = el('div.warn');
    const box = el('div.slot', {}, [
      el('div.slot-label', {}, label),
      card, warn,
      el('div.row', {}, [
        el('button.btn.sm', { type: 'button', onclick: () => autoFind(key, true) }, '🔎 자동 찾기'),
        el('button.btn.sm', { type: 'button', onclick: () => searchOnYouTube(searchSuffix) }, '유튜브에서 직접 찾기'),
        el('button.btn.sm', { type: 'button', onclick: () => pasteInto(key) }, '링크 붙여넣기'),
        key === 'orig' ? el('button.btn.sm', { type: 'button', onclick: () => { st.orig = null; drawSlot('orig'); } }, '비우기') : null,
      ]),
      cands,
    ]);
    return { box, card, cands, warn, finder, searchSuffix };
  }

  async function describe(v) {
    if (v.title) return v;
    try { Object.assign(v, await yt.videoInfo(v.id)); } catch (e) { v.error = e.message; }
    return v;
  }

  async function drawSlot(key) {
    const slot = slots[key];
    const v = st[key];
    slot.card.innerHTML = '';
    slot.warn.textContent = '';
    if (!v) {
      slot.card.append(el('div.vcard-empty', {}, key === 'mr' ? '노래방 영상이 필요합니다' : '없음 (🎤 버튼이 꺼집니다)'));
      return;
    }
    slot.card.append(
      el('img.vthumb', { src: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`, alt: '' }),
      el('div.vinfo', {}, [el('div.vtitle', {}, v.title || '영상 정보 불러오는 중…'), el('div.small', {}, v.channel || '')]),
    );
    await describe(v);
    if (st[key] !== v) return;
    slot.card.querySelector('.vtitle').textContent = v.title || v.error || `영상 ${v.id}`;
    slot.card.querySelector('.small').textContent = v.channel || '';
    if (v.embeddable === false) slot.warn.textContent = '⚠ 이 영상은 앱에서 재생할 수 없게 막혀 있습니다. 다른 영상을 골라 주세요.';
    else if (key === 'mr' && v.title && !yt.isKaraoke(v.title, v.channel)) slot.warn.textContent = '⚠ 노래방(반주) 영상이 아닌 것 같습니다. 이대로면 처음부터 가수 노래가 나옵니다.';
    else if (key === 'orig' && v.title && yt.isKaraoke(v.title, v.channel)) slot.warn.textContent = '⚠ 노래방 영상 같습니다. 원곡 자리에는 가수가 부른 영상을 넣어 주세요.';
  }

  function drawCandidates(key, list) {
    const slot = slots[key];
    slot.cands.innerHTML = '';
    if (!list.length) return;
    slot.cands.append(el('div.small', {}, '다른 후보 (누르면 바꿉니다)'));
    for (const v of list.slice(0, 5)) {
      const row = el('button.cand', {
        type: 'button',
        onclick: () => {
          st[key] = { ...v };
          drawSlot(key);
          slot.cands.querySelectorAll('.cand').forEach((c) => c.classList.toggle('on', c === row));
        },
      }, [
        el('img.cthumb', { src: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`, alt: '' }),
        el('div.vinfo', {}, [el('div.ctitle', {}, v.title), el('div.small', {}, v.channel)]),
      ]);
      if (st[key] && st[key].id === v.id) row.classList.add('on');
      slot.cands.append(row);
    }
  }

  async function autoFind(key, manual) {
    if (!yt.hasApiKey()) {
      if (manual) toast('자동 찾기를 쓰려면 설정에서 유튜브 API 키를 넣어 주세요', 3500);
      return;
    }
    const title = f.title.value.trim();
    const artist = f.artist.value.trim();
    if (!title) { if (manual) toast('제목을 먼저 입력해 주세요'); return; }
    const slot = slots[key];
    slot.cands.innerHTML = '';
    slot.cands.append(el('div.small', {}, '찾는 중…'));
    try {
      const list = await slot.finder(title, artist);
      if (!list.length) {
        slot.cands.innerHTML = '';
        slot.cands.append(el('div.small', {}, '찾지 못했습니다. [유튜브에서 직접 찾기]를 이용해 주세요.'));
        return;
      }
      if (!st[key] || manual) { st[key] = { ...list[0] }; drawSlot(key); }
      drawCandidates(key, list);
    } catch (e) {
      slot.cands.innerHTML = '';
      slot.cands.append(el('div.small', {}, '찾기 실패: ' + e.message));
    }
  }

  function searchOnYouTube(suffix) {
    const q = `${f.artist.value} ${f.title.value} ${suffix}`.trim();
    if (!f.title.value.trim()) { toast('제목을 먼저 입력해 주세요'); return; }
    openExternal(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`);
    toast('영상을 찾은 뒤 [공유] → [EarllnSing에 추가]를 누르면 여기에 들어갑니다', 4500);
  }

  async function pasteInto(key) {
    const t = await readClipboard();
    const id = parseYouTubeId(findYouTubeUrl(t) || t);
    if (!id) { toast('클립보드에 유튜브 링크가 없습니다'); return; }
    st[key] = { id };
    slots[key].cands.innerHTML = '';
    drawSlot(key);
  }

  /** 링크 하나 → 노래방/원곡 자동 판단 후 자리에 넣고 짝 영상 찾기 */
  async function handleLink(text) {
    const id = parseYouTubeId(findYouTubeUrl(text) || text);
    if (!id) { status.textContent = text ? '유튜브 링크를 인식할 수 없습니다' : ''; return; }
    status.textContent = '영상 정보를 가져오는 중…';
    let v = { id };
    try { v = await yt.videoInfo(id); } catch (e) { status.textContent = '영상 정보를 가져오지 못했습니다: ' + e.message; }
    const karaoke = v.title ? yt.isKaraoke(v.title, v.channel) : true;
    const key = karaoke ? 'mr' : 'orig';
    st[key] = v;
    slots[key].cands.innerHTML = '';
    if (v.title) {
      const parsed = parseVideoTitle(v.title, v.channel);
      if (!f.title.value.trim()) f.title.value = parsed.title;
      if (!f.artist.value.trim()) f.artist.value = parsed.artist;
      status.textContent = karaoke ? '노래방 영상으로 넣었습니다.' : '원곡 영상으로 넣었습니다.';
    }
    const dup = karaoke && store.findByMr(id);
    if (dup && (!song || dup.id !== song.id)) status.textContent = `⚠ 이미 등록된 노래방 영상입니다: ${dup.title}`;
    drawSlot(key);
    f.link.value = '';
    const other = karaoke ? 'orig' : 'mr';
    autoNumbers(false);
    if (!st[other]) {
      if (yt.hasApiKey()) { status.textContent += ` ${karaoke ? '원곡' : '노래방'} 영상을 자동으로 찾는 중…`; await autoFind(other, false); status.textContent = status.textContent.replace(/ \S+ 영상을 자동으로 찾는 중…$/, ''); }
      else status.textContent += ` ${karaoke ? '원곡' : '노래방'} 영상은 [유튜브에서 직접 찾기]로 넣어 주세요. (설정에서 API 키를 넣으면 자동으로 찾습니다)`;
    }
  }

  f.link.addEventListener('change', () => handleLink(f.link.value));
  // 제목/가수를 고치면 비어 있는 번호를 다시 찾는다
  const refindNumbers = () => { if ((!f.tjNo.value && !numTouched.tj) || (!f.kyNo.value && !numTouched.ky)) autoNumbers(false); };
  f.title.addEventListener('change', refindNumbers);
  f.artist.addEventListener('change', refindNumbers);

  const body = [
    el('label.lbl', {}, '유튜브 링크 넣기'),
    el('div.row', {}, [f.link, el('button.btn.sm', { type: 'button', onclick: async () => handleLink(await readClipboard()) }, '붙여넣기')]),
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
    slots.mr.box,
    slots.orig.box,
    el('details.adv', {}, [
      el('summary', {}, '원곡 싱크 (고급)'),
      el('div.row', {}, [el('span.lbl-inline', {}, '반주 0초일 때 원곡 위치(초)'), f.origOffset]),
      el('div.hint', {}, '재생 화면의 ⚙ 싱크에서 들으면서 맞추는 게 편합니다.'),
    ]),
  ];

  const save = async () => {
    if (!st.mr) { toast('노래방 영상을 넣어 주세요'); return; }
    const data = {
      mrId: st.mr.id,
      origId: st.orig ? st.orig.id : '',
      title: f.title.value.trim() || st.mr.title || '제목 없음',
      artist: f.artist.value.trim(),
      origOffset: Number(f.origOffset.value) || 0,
      tjNo: f.tjNo.value.replace(/\D/g, ''),
      kyNo: f.kyNo.value.replace(/\D/g, ''),
    };
    if (isNew) {
      const dup = store.findByMr(data.mrId);
      if (dup && !(await confirmDialog(`이미 등록된 노래방 영상입니다 (${dup.title}). 그래도 추가할까요?`, '추가'))) return;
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

  drawSlot('mr');
  drawSlot('orig');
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
  if (!id || id === lastClipOffered || store.findByMr(id) || store.songs().some((s) => s.origId === id)) return;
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

  const keyInput = el('input.input', { type: 'password', placeholder: 'AIza로 시작하는 키', value: st.ytApiKey || '', autocomplete: 'off' });
  const keyStatus = el('div.hint', {}, st.ytApiKey ? '키가 저장되어 있습니다.' : '키가 없으면 자동 찾기를 쓸 수 없습니다.');
  const saveKey = async () => {
    const k = keyInput.value.trim();
    store.updateSettings({ ytApiKey: k });
    if (!k) { keyStatus.textContent = '키를 지웠습니다.'; return; }
    keyStatus.textContent = '확인 중…';
    try {
      await yt.videoInfo('jNQXAC9IVRw');
      keyStatus.textContent = '✔ 키가 정상 동작합니다.';
    } catch (e) {
      keyStatus.textContent = '✖ ' + e.message;
    }
  };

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

  openModal('설정', [
    el('div.set-section', {}, '화면 (주간/야간)'),
    themeRow,
    el('div.hint', {}, `자동: 해가 떠 있는 동안 밝은 화면, 해가 지면 어두운 화면. ${todaySunText()}`),

    el('div.set-section', {}, '반복 재생'),
    repeatRow,
    el('div.hint', {}, '전체 반복: 재생을 시작한 목록(전체/애창곡/가수별 등)을 끝까지 재생한 뒤 처음부터 다시 재생합니다.'),

    el('div.set-section', {}, '유튜브 API 키 (짝 영상 자동 찾기)'),
    el('div.row', {}, [keyInput, el('button.btn.sm.primary', { type: 'button', onclick: saveKey }, '저장·확인')]),
    keyStatus,
    el('details.adv', {}, [
      el('summary', {}, 'API 키 받는 방법 (무료, 약 10분)'),
      el('ol.steps', {}, [
        el('li', {}, '구글 클라우드 콘솔(console.cloud.google.com)에 구글 계정으로 로그인'),
        el('li', {}, '상단의 프로젝트 선택 → [새 프로젝트] → 이름 아무거나 → 만들기'),
        el('li', {}, '[API 및 서비스] → [라이브러리] → "YouTube Data API v3" 검색 → [사용]'),
        el('li', {}, '[API 및 서비스] → [사용자 인증 정보] → [사용자 인증 정보 만들기] → [API 키]'),
        el('li', {}, '만들어진 키를 눌러 [API 제한사항]에서 "YouTube Data API v3"만 선택 후 저장 (애플리케이션 제한사항은 "없음")'),
        el('li', {}, '키를 복사해 위 칸에 붙여넣고 [저장·확인]'),
      ]),
      el('div.hint', {}, '무료 사용량으로 하루 약 50곡 정도 자동 찾기가 됩니다. 결제 정보는 넣지 않아도 됩니다. 키는 이 휴대폰에만 저장되고 백업 파일에는 들어가지 않습니다.'),
      el('button.btn.sm', { type: 'button', onclick: () => openExternal('https://console.cloud.google.com/apis/library/youtube.googleapis.com') }, '구글 클라우드 콘솔 열기'),
    ]),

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
