// 재생 화면
// - 곡마다 등록한 유튜브 영상 하나를 가로 전체 화면으로 그대로 재생한다
// - 재생 관련 조작만: 재생/일시정지, 처음부터, 10초 앞/뒤, 이전/다음 곡, 종료
// - 큰 음축소 버튼: 영상(가사)은 계속 진행되고 음량만 확 줄인다. 시작 상태와 줄일 음량은 설정에서
// - 확대: 영상 속 가사가 크게 보이도록 아래쪽 기준으로 화면을 키운다 (가장자리 잘림)
//   두 손가락 핀치로 배율 조절, 맞춘 배율은 기억
// - 유튜브 자막: 곡마다 켜기/끄기 (기본 끔, 켜면 크게). 가사가 자막으로만 나오는 영상용
// - 유튜브처럼 화면 왼쪽/오른쪽을 두 번 톡톡 치면 10초 뒤로/앞으로 (계속 치면 더 이동)

import { el, fmtTime, clamp, toast } from './util.js';
import * as store from './store.js';
import { keepScreenOn, setImmersive, setLandscape } from './bridge.js';

// ---------- YouTube IFrame API 로딩 ----------
let ytReady = null;
function loadYouTubeApi() {
  if (ytReady) return ytReady;
  ytReady = new Promise((resolve, reject) => {
    if (window.YT && window.YT.Player) { resolve(window.YT); return; }
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev && prev(); resolve(window.YT); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { ytReady = null; reject(new Error('유튜브에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요.')); };
    document.head.appendChild(s);
  });
  return ytReady;
}

const YT_ERRORS = {
  2: '영상 주소가 올바르지 않습니다.',
  5: '이 영상은 재생할 수 없습니다.',
  100: '영상이 삭제되었거나 비공개입니다.',
  101: '영상 주인이 다른 앱에서의 재생을 막아 두었습니다. 곡 편집에서 다른 영상으로 바꿔 주세요.',
  150: '영상 주인이 다른 앱에서의 재생을 막아 두었습니다. 곡 편집에서 다른 영상으로 바꿔 주세요.',
  153: '유튜브가 재생을 거부했습니다(153). 앱을 최신 버전으로 업데이트해 주세요.',
};

const REPEAT_LABEL = { none: '반복 안 함', one: '한 곡 반복', all: '전체 반복' };

export class KaraokePlayer {
  constructor(root, { onClose, onEditSong }) {
    this.root = root;
    this.onClose = onClose;
    this.onEditSong = onEditSong;
    this.song = null;
    this.playlist = [];
    this.index = 0;
    this.mr = null;
    this.mrReady = false;
    this.playing = false;
    this.muted = false;
    this.zoomed = false;
    this.counted = false;
    this.lastRaw = 0;
    this.lastRawAt = 0;
    this.raf = 0;
    this.hideTimer = 0;
    this.errorSkipTimer = 0;
    this.buildDom();
  }

  // ---------- 화면 구성 ----------
  buildDom() {
    const r = this.root;
    r.innerHTML = '';
    const u = (this.ui = {});
    const btn = (label, cls, fn, title) => el(`button.pc${cls ? '.' + cls : ''}`, {
      type: 'button', title: title || '',
      onclick: (e) => { e.stopPropagation(); fn(); this.poke(); },
    }, label);

    u.stage = el('div.stage');
    u.stage.addEventListener('pointerup', (e) => {
      if (this.pinchUsed) return;
      if (e.target.closest('button, .p-progress, .p-message')) return;
      this.handleTap(e);
    });
    this.bindPinch(u.stage);
    u.zoomInd = el('div.zoom-ind');
    u.seekInd = { left: el('div.seek-ind.left'), right: el('div.seek-ind.right') };
    u.video = el('div.video-wrap', {}, [el('div', { id: 'yt-mr' })]);
    u.loading = el('div.p-loading', {}, '불러오는 중…');
    u.message = el('div.p-message');

    u.title = el('div.p-title');
    u.time = el('div.p-time');
    u.repeatInfo = el('div.p-repeat');
    u.playBtn = btn('⏸', 'big', () => this.togglePlay(), '재생/일시정지');
    u.progress = el('div.p-progress', {}, [
      el('div.p-progress-track', {}, [(u.progressBar = el('div.p-progress-bar', {}, [el('div.p-progress-thumb')]))]),
    ]);
    this.bindProgressDrag();

    u.controls = el('div.controls', { onclick: (e) => e.stopPropagation() }, [
      el('div.ctl-top', {}, [
        btn('✕', 'close', () => this.close(), '닫기'),
        el('div.ctl-info', {}, [u.title, el('div.ctl-sub', {}, [u.time, u.repeatInfo])]),
        (u.ccBtn = btn('💬 자막', 'sm', () => this.toggleCaptions(), '유튜브 자막 켜기/끄기 (곡마다 기억)')),
        (u.zoomBtn = btn('🔍 확대', 'sm', () => this.toggleZoom(), '화면 확대 (가사 크게)')),
        btn('✏ 편집', 'sm', () => { this.pause(); this.onEditSong && this.onEditSong(this.song); }, '곡 편집'),
      ]),
      el('div.ctl-mid', {}, [
        btn('⏮', 'mid', () => this.prev(), '이전 곡 / 처음부터'),
        btn('⏪', 'mid', () => this.seekBy(-10), '10초 뒤로'),
        u.playBtn,
        btn('⏩', 'mid', () => this.seekBy(10), '10초 앞으로'),
        btn('⏭', 'mid', () => this.next(true), '다음 곡'),
      ]),
      u.progress,
    ]);

    u.muteBtn = el('button.mute-float', {
      type: 'button',
      onclick: (e) => { e.stopPropagation(); this.toggleMute(); this.poke(); },
    }, [(u.muteIcon = el('span.mf-icon')), (u.muteLabel = el('span.mf-label'))]);
    u.stage.append(u.video, u.loading, u.message, u.seekInd.left, u.seekInd.right, u.zoomInd, u.controls, u.muteBtn);
    r.append(u.stage);
  }

  // ---------- 재생 ----------
  /** playlist: 곡 id 배열, index: 시작 위치 */
  playList(playlist, index) {
    // 목록 재생을 시작할 때 설정값으로 시작하고, 이후 곡이 넘어가도 누른 상태를 유지한다
    this.muted = !!store.settings().muteDefault;
    this.zoomed = !!store.settings().zoomDefault;
    this.playlist = playlist.slice();
    this.index = clamp(index, 0, this.playlist.length - 1);
    const s = store.getSong(this.playlist[this.index]);
    if (s) this.open(s);
  }

  async open(song) {
    this.teardown();
    clearTimeout(this.errorSkipTimer);
    this.song = song;
    this.mrIdLoaded = song.mrId;     // 편집으로 영상이 바뀌었는지 알기 위해 기억
    this.ccOn = !!song.cc;
    this.ccWarned = false;
    this.counted = false;
    this.lastRaw = 0;
    this.lastRawAt = performance.now();
    this.root.classList.remove('hidden');
    document.body.classList.add('playing');
    keepScreenOn(true);
    setImmersive(true);
    setLandscape(true);

    const u = this.ui;
    u.title.textContent = `${song.title}${song.artist ? ' - ' + song.artist : ''}`;
    u.loading.classList.remove('hidden');
    u.message.innerHTML = '';
    this.updateLabels();
    this.updateMute();
    this.updateZoom();
    this.updateCaptionsBtn();
    this.showControls();

    let YT;
    try {
      YT = await loadYouTubeApi();
    } catch (e) {
      this.showError(e.message);
      return;
    }
    if (this.song !== song) return;

    u.video.innerHTML = '<div id="yt-mr"></div>';
    const vars = {
      autoplay: 1, controls: 0, disablekb: 1, fs: 0, rel: 0, playsinline: 1,
      iv_load_policy: 3, modestbranding: 1, cc_load_policy: this.ccOn ? 1 : 0, cc_lang_pref: 'ko', hl: 'ko', origin: location.origin,
    };

    // 곡을 빨리 넘길 때 이전 플레이어의 늦은 이벤트는 무시한다
    const mr = new YT.Player('yt-mr', {
      width: '100%', height: '100%', videoId: song.mrId, playerVars: vars,
      events: {
        onReady: () => {
          if (this.mr !== mr) return;
          this.mrReady = true;
          mr.unMute();
          mr.setVolume(this.volume());
          this.applyCaptions();
          mr.playVideo();
        },
        // 자막 모듈이 (계정/기기 설정 때문에) 뒤늦게 켜질 때마다 다시 끈다
        onApiChange: () => { if (this.mr === mr) this.applyCaptions(); },
        onStateChange: (e) => { if (this.mr === mr) this.onMrState(e.data); },
        onError: (e) => { if (this.mr === mr) this.showError(YT_ERRORS[e.data] || `재생 오류 (${e.data})`, true); },
      },
    });
    this.mr = mr;

    const loop = () => { this.tick(); this.raf = requestAnimationFrame(loop); };
    this.raf = requestAnimationFrame(loop);
  }

  showError(msg, canSkip = false) {
    const u = this.ui;
    u.loading.classList.add('hidden');
    u.message.innerHTML = '';
    const hasNext = canSkip && this.playlist.length > 1 && store.settings().repeat !== 'one';
    u.message.append(
      el('div', {}, '⚠ ' + msg),
      hasNext ? el('div.small', {}, '5초 뒤 다음 곡으로 넘어갑니다') : null,
      el('div.p-msg-actions', {}, [
        el('button.pc.sm', { type: 'button', onclick: (e) => { e.stopPropagation(); clearTimeout(this.errorSkipTimer); this.onEditSong && this.onEditSong(this.song); } }, '곡 편집'),
        el('button.pc.sm', { type: 'button', onclick: (e) => { e.stopPropagation(); this.close(); } }, '닫기'),
      ]),
    );
    this.showControls();
    // 운전 중 손을 대지 않아도 되도록 재생할 수 없는 곡은 건너뛴다
    if (hasNext) this.errorSkipTimer = setTimeout(() => this.next(true), 5000);
  }

  onMrState(s) {
    // -1 미시작, 0 종료, 1 재생, 2 일시정지, 3 버퍼링, 5 대기
    const u = this.ui;
    if (s === 1) {
      u.loading.classList.add('hidden');
      if (!this.counted) {
        this.counted = true;
        store.markPlayed(this.song.id);
        // 자막은 재생이 시작된 뒤에 켜지는 경우가 있어 몇 번 더 끈다
        for (const ms of [500, 1500, 4000]) setTimeout(() => this.applyCaptions(ms === 4000), ms);
      }
      this.applyCaptions();
      this.playing = true;
      u.playBtn.textContent = '⏸';
      this.lastRaw = this.mr.getCurrentTime();
      this.lastRawAt = performance.now();
      this.poke();
    } else if (s === 2) {
      this.playing = false;
      u.playBtn.textContent = '▶';
      this.showControls();
    } else if (s === 0) {
      this.playing = false;
      this.onEnded();
    }
  }

  onEnded() {
    const repeat = store.settings().repeat;
    if (repeat === 'one') {
      store.markPlayed(this.song.id);
      this.seek(0);
      this.mr.playVideo();
      return;
    }
    if (this.index < this.playlist.length - 1 || repeat === 'all') this.next(false);
    else this.close();
  }

  /** 다음 곡. manual=true면 사용자가 누른 것 (한 곡 반복이어도 넘어간다) */
  next(manual) {
    if (!this.playlist.length) { this.close(); return; }
    let i = this.index + 1;
    if (i >= this.playlist.length) {
      if (store.settings().repeat === 'all' || manual) i = 0;
      else { this.close(); return; }
    }
    this.index = i;
    const s = store.getSong(this.playlist[i]);
    if (s) this.open(s);
    else this.close();
  }

  /** 3초 넘게 재생했으면 처음부터, 아니면 이전 곡 */
  prev() {
    if (this.mrTime() > 3 || this.playlist.length < 2) { this.seek(0); return; }
    this.index = (this.index - 1 + this.playlist.length) % this.playlist.length;
    const s = store.getSong(this.playlist[this.index]);
    if (s) this.open(s);
  }

  /** 현재 재생 위치(초). 화면 갱신용으로 보간한다. */
  mrTime() {
    if (!this.mr || !this.mrReady || !this.mr.getCurrentTime) return 0;
    const raw = this.mr.getCurrentTime() || 0;
    const now = performance.now();
    if (raw !== this.lastRaw) { this.lastRaw = raw; this.lastRawAt = now; }
    if (!this.playing) return this.lastRaw;
    return Math.min(this.lastRaw + (now - this.lastRawAt) / 1000, this.lastRaw + 0.6);
  }

  duration() {
    return this.mr && this.mrReady && this.mr.getDuration ? this.mr.getDuration() || 0 : 0;
  }

  // ---------- 자막 / 확대 ----------
  /** 곡 설정대로 자막을 켜거나 끈다. lastTry=true면 자막이 없을 때 알려 준다 */
  applyCaptions(lastTry = false) {
    if (this.ccOn) this.showCaptions(lastTry);
    else this.hideCaptions();
  }

  /** 유튜브 자막을 크게 켠다. 한국어 자막(직접 올린 것 우선)을 고른다 */
  showCaptions(lastTry) {
    const mr = this.mr;
    if (!mr || !this.mrReady) return;
    try { mr.loadModule && mr.loadModule('captions'); } catch {}
    let list = [];
    try { list = (mr.getOption && mr.getOption('captions', 'tracklist')) || []; } catch {}
    if (list.length) {
      const ko = list.filter((t) => /^ko/i.test(t.languageCode || ''));
      const pick = ko.find((t) => t.kind !== 'asr') || ko[0] || list.find((t) => t.kind !== 'asr') || list[0];
      try { mr.setOption('captions', 'track', { languageCode: pick.languageCode }); } catch {}
    } else if (lastTry && !this.ccWarned && this.playing) {
      this.ccWarned = true;
      toast('이 영상에는 유튜브 자막이 없는 것 같습니다. 가사가 들어간 영상으로 바꿔 보세요.', 4000);
    }
    try { mr.setOption && mr.setOption('captions', 'fontSize', 3); } catch {}
  }

  toggleCaptions(force) {
    this.ccOn = force != null ? force : !this.ccOn;
    if (this.song) store.updateSong(this.song.id, { cc: this.ccOn });
    this.ccWarned = false;
    this.updateCaptionsBtn();
    this.applyCaptions();
    if (this.ccOn) setTimeout(() => this.applyCaptions(true), 2500);
  }

  updateCaptionsBtn() {
    this.ui.ccBtn.textContent = this.ccOn ? '💬 자막 끄기' : '💬 자막 켜기';
    this.ui.ccBtn.classList.toggle('on', this.ccOn);
  }

  /** 유튜브 자막을 끈다. 계정·기기 설정 때문에 켜져 나오는 경우가 있다 */
  hideCaptions() {
    const mr = this.mr;
    if (!mr) return;
    try { mr.setOption && mr.setOption('captions', 'track', {}); } catch {}
    try { mr.unloadModule && mr.unloadModule('captions'); } catch {}
    try { mr.unloadModule && mr.unloadModule('cc'); } catch {}
  }

  toggleZoom(force) {
    this.zoomed = force != null ? force : !this.zoomed;
    this.updateZoom();
  }

  /** 두 손가락 핀치: 벌리면 확대, 오므리면 축소. 손을 떼면 배율을 저장 */
  bindPinch(stage) {
    const pts = new Map();
    const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
    stage.addEventListener('pointerdown', (e) => {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1) this.pinchUsed = false;
      if (pts.size === 2) {
        this.pinch = { d0: dist(), s0: this.zoomed ? store.zoomLevel() : 1, scale: null };
        this.pinchUsed = true;
        clearTimeout(this.tapTimer);
        this.tapSeq = null;
      }
    });
    stage.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!this.pinch || pts.size < 2) return;
      const scale = clamp(this.pinch.s0 * (dist() / this.pinch.d0), store.ZOOM_MIN, store.ZOOM_MAX);
      this.pinch.scale = scale;
      this.applyScale(scale, true);
      this.showZoomInd(scale);
    });
    const up = (e) => {
      if (!pts.delete(e.pointerId)) return;
      if (this.pinch && pts.size < 2) {
        const scale = this.pinch.scale;
        this.pinch = null;
        if (scale != null) {
          if (scale < 1.05) this.zoomed = false;
          else { this.zoomed = true; store.updateSettings({ zoomLevel: Math.round(scale * 100) / 100 }); }
        }
        this.updateZoom();
      }
    };
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', up);
  }

  applyScale(scale, live) {
    const v = this.ui.video;
    v.style.transition = live ? 'none' : '';
    v.style.transform = scale > 1 ? `scale(${scale})` : '';
  }

  showZoomInd(scale) {
    const ind = this.ui.zoomInd;
    ind.textContent = scale < 1.05 ? '원래 크기' : `${scale.toFixed(1)}배`;
    ind.classList.add('show');
    clearTimeout(ind.timer);
    ind.timer = setTimeout(() => ind.classList.remove('show'), 800);
  }

  updateZoom() {
    this.applyScale(this.zoomed ? store.zoomLevel() : 1, false);
    this.root.classList.toggle('zoomed', this.zoomed);
    this.ui.zoomBtn.textContent = this.zoomed ? '🔍 원래대로' : '🔍 확대';
  }

  // ---------- 음축소 ----------
  /** 지금 적용할 음량(%). this.muted = 음량을 줄인 상태 */
  volume() {
    return this.muted ? store.quietLevel() : 100;
  }

  toggleMute(force) {
    this.muted = force != null ? force : !this.muted;
    if (this.mr && this.mrReady) { this.mr.unMute(); this.mr.setVolume(this.volume()); }
    this.updateMute();
  }

  updateMute() {
    this.ui.muteBtn.classList.toggle('on', this.muted);
    this.ui.muteIcon.textContent = this.muted ? '🔈' : '🔊';
    this.ui.muteLabel.textContent = this.muted ? `원래대로` : '음축소';
    this.ui.muteBtn.title = this.muted ? `지금 음량 ${this.volume()}%` : '';
  }

  // ---------- 조작 ----------
  togglePlay() {
    if (!this.mr || !this.mrReady) return;
    if (this.playing) this.pause();
    else this.mr.playVideo();
  }

  pause() {
    if (this.mr && this.mrReady) this.mr.pauseVideo();
  }

  seek(sec) {
    if (!this.mr || !this.mrReady) return;
    const dur = this.duration();
    sec = clamp(sec, 0, dur ? dur - 0.5 : sec);
    this.mr.seekTo(sec, true);
    this.lastRaw = sec;
    this.lastRawAt = performance.now();
  }

  seekBy(d) { this.seek(this.mrTime() + d); }

  updateLabels() {
    const rep = store.settings().repeat;
    const pos = this.playlist.length > 1 ? ` · ${this.index + 1}/${this.playlist.length}곡` : '';
    this.ui.repeatInfo.textContent = `🔁 ${REPEAT_LABEL[rep]}${pos}`;
  }

  /** 진행 막대: 누르거나 손가락으로 끌어서 원하는 위치로 이동 (손을 뗄 때 이동) */
  bindProgressDrag() {
    const p = this.ui.progress;
    const fracAt = (e) => {
      const rect = p.getBoundingClientRect();
      return clamp((e.clientX - rect.left) / rect.width, 0, 1);
    };
    const preview = (e) => {
      const dur = this.duration();
      if (!dur) return;
      this.dragFrac = fracAt(e);
      this.ui.progressBar.style.width = `${this.dragFrac * 100}%`;
      this.ui.time.textContent = `${fmtTime(this.dragFrac * dur)} / ${fmtTime(dur)}`;
      this.poke();
    };
    p.addEventListener('click', (e) => e.stopPropagation());
    p.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (!this.duration()) return;
      this.dragging = true;
      p.classList.add('dragging');
      try { p.setPointerCapture(e.pointerId); } catch {}
      preview(e);
    });
    p.addEventListener('pointermove', (e) => { if (this.dragging) preview(e); });
    const end = (e, apply) => {
      if (!this.dragging) return;
      this.dragging = false;
      p.classList.remove('dragging');
      const dur = this.duration();
      if (apply && dur && this.dragFrac != null) this.seek(this.dragFrac * dur);
      this.dragFrac = null;
      this.poke();
    };
    p.addEventListener('pointerup', (e) => end(e, true));
    p.addEventListener('pointercancel', (e) => end(e, false));
  }

  tick() {
    if (!this.song || this.dragging) return;
    const t = this.mrTime();
    const dur = this.duration();
    this.ui.time.textContent = `${fmtTime(t)} / ${fmtTime(dur)}`;
    this.ui.progressBar.style.width = dur ? `${(t / dur) * 100}%` : '0';
  }

  // ---------- 컨트롤 표시 ----------
  showControls() {
    this.root.classList.add('show-controls');
    this.poke();
  }

  poke() {
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      if (this.playing && !this.dragging) this.root.classList.remove('show-controls');
    }, 4000);
  }

  /**
   * 화면 톡톡: 한 번 → 조작 버튼 보이기/숨기기
   * 왼쪽·오른쪽 1/3을 두 번 → 10초 뒤로·앞으로, 이어서 치면 10초씩 더
   */
  handleTap(e) {
    const rect = this.ui.stage.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const zone = x < 0.35 ? 'left' : x > 0.65 ? 'right' : 'center';
    const now = performance.now();
    const seq = this.tapSeq;
    clearTimeout(this.tapTimer);
    if (zone !== 'center' && seq && seq.zone === zone && now - seq.at < 450) {
      seq.at = now;
      seq.total += 10;
      this.seekBy(zone === 'left' ? -10 : 10);
      this.showSeekInd(zone, seq.total);
      return;
    }
    this.tapSeq = { zone, at: now, total: 0 };
    if (zone === 'center') { this.toggleControls(); return; }
    // 두 번째 톡을 기다렸다가 오지 않으면 한 번 톡으로 처리
    this.tapTimer = setTimeout(() => this.toggleControls(), 300);
  }

  showSeekInd(zone, sec) {
    const ind = this.ui.seekInd[zone];
    ind.textContent = zone === 'left' ? `⏪ ${sec}초` : `${sec}초 ⏩`;
    ind.classList.remove('show');
    void ind.offsetWidth;
    ind.classList.add('show');
    clearTimeout(ind.timer);
    ind.timer = setTimeout(() => ind.classList.remove('show'), 700);
  }

  toggleControls() {
    if (this.root.classList.contains('show-controls')) {
      clearTimeout(this.hideTimer);
      this.root.classList.remove('show-controls');
    } else this.showControls();
  }

  /** 곡 정보가 바뀌었을 때(편집 후) 다시 읽기 */
  refreshSong() {
    if (!this.song) return;
    const s = store.getSong(this.song.id);
    if (!s) { this.close(); return; }
    if (s.mrId !== this.mrIdLoaded) { this.open(s); return; }
    this.song = s;
    this.ui.title.textContent = `${s.title}${s.artist ? ' - ' + s.artist : ''}`;
    this.updateLabels();
  }

  teardown() {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.hideTimer);
    try { this.mr && this.mr.destroy(); } catch {}
    this.mr = null;
    this.mrReady = false;
    this.playing = false;
  }

  close() {
    clearTimeout(this.errorSkipTimer);
    this.teardown();
    this.song = null;
    this.root.classList.add('hidden');
    document.body.classList.remove('playing');
    keepScreenOn(false);
    setImmersive(false);
    setLandscape(false);
    this.onClose && this.onClose();
  }

  isOpen() { return !this.root.classList.contains('hidden'); }

  /** 뒤로가기 처리. 처리했으면 true */
  handleBack() {
    if (!this.isOpen()) return false;
    this.close();
    return true;
  }
}
