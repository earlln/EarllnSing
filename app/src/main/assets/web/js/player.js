// 재생 화면
// - 노래방(반주) 영상을 가로 전체 화면으로 재생: 영상 속 가사가 한 글자씩 진행된다
// - 원곡 영상을 소리 없이 같은 위치로 함께 재생해 두고, [🎤 원곡]을 누르면
//   반주 영상은 소리만 끄고 계속 재생(가사 계속 진행), 원곡 소리를 켠다
// - 재생 관련 조작만: 재생/일시정지, 처음부터, 10초 앞/뒤, 이전/다음 곡, 종료, 원곡 싱크

import { el, fmtTime, toast, clamp } from './util.js';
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
    this.orig = null;
    this.mrReady = false;
    this.origReady = false;
    this.playing = false;
    this.origOn = false;
    this.counted = false;
    this.lastRaw = 0;
    this.lastRawAt = 0;
    this.raf = 0;
    this.syncTimer = 0;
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

    u.stage = el('div.stage', { onclick: () => this.toggleControls() });
    u.video = el('div.video-wrap', {}, [el('div', { id: 'yt-mr' })]);
    u.origHolder = el('div.orig-holder', {}, [el('div', { id: 'yt-orig' })]);
    u.loading = el('div.p-loading', {}, '불러오는 중…');
    u.message = el('div.p-message');

    u.origBtn = el('button.orig-float', {
      type: 'button',
      onclick: (e) => { e.stopPropagation(); this.toggleOriginal(); },
    }, [el('span.of-icon', {}, '🎤'), (u.origLabel = el('span.of-label', {}, '원곡'))]);
    u.badge = el('div.orig-badge', {}, '🎤 원곡 재생 중');

    u.title = el('div.p-title');
    u.time = el('div.p-time');
    u.repeatInfo = el('div.p-repeat');
    u.playBtn = btn('⏸', 'big', () => this.togglePlay(), '재생/일시정지');
    u.progress = el('div.p-progress', {}, [(u.progressBar = el('div.p-progress-bar'))]);
    u.progress.addEventListener('click', (e) => {
      e.stopPropagation();
      const rect = u.progress.getBoundingClientRect();
      const dur = this.duration();
      if (dur) this.seek(((e.clientX - rect.left) / rect.width) * dur);
      this.poke();
    });

    u.controls = el('div.controls', { onclick: (e) => e.stopPropagation() }, [
      el('div.ctl-top', {}, [
        btn('✕', 'close', () => this.close(), '닫기'),
        el('div.ctl-info', {}, [u.title, el('div.ctl-sub', {}, [u.time, u.repeatInfo])]),
        btn('⚙ 싱크', 'sm', () => this.toggleSyncPanel(), '원곡 싱크 조절'),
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

    u.syncPanel = this.buildSyncPanel();
    u.stage.append(u.video, u.origHolder, u.loading, u.message, u.badge, u.controls, u.origBtn, u.syncPanel);
    r.append(u.stage);
  }

  buildSyncPanel() {
    const mk = (label, fn) => el('button.pc.sm', { type: 'button', onclick: (e) => { e.stopPropagation(); fn(); } }, label);
    this.ui.origOff = el('span.sp-val');
    return el('div.sync-panel.hidden', { onclick: (e) => e.stopPropagation() }, [
      el('div.sp-title', {}, '원곡 싱크 조절'),
      el('div.sp-hint', {}, '🎤 원곡을 켜고 들으면서 맞추세요. 곡마다 저장됩니다.'),
      el('div.sp-row', {}, [
        mk('－0.5', () => this.adjustOrig(-0.5)), mk('－0.1', () => this.adjustOrig(-0.1)),
        this.ui.origOff,
        mk('＋0.1', () => this.adjustOrig(0.1)), mk('＋0.5', () => this.adjustOrig(0.5)),
      ]),
      el('div.sp-hint', {}, '원곡이 가사보다 늦게 나오면 ＋, 먼저 나오면 －'),
      el('div.sp-row', {}, [
        mk('✏ 곡 편집', () => { this.pause(); this.onEditSong && this.onEditSong(this.song); }),
        mk('닫기', () => this.toggleSyncPanel(false)),
      ]),
    ]);
  }

  // ---------- 재생 ----------
  /** playlist: 곡 id 배열, index: 시작 위치 */
  playList(playlist, index) {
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
    this.origIdLoaded = song.origId;
    this.origOn = false;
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
    u.badge.classList.remove('show');
    u.origBtn.classList.remove('on');
    u.origBtn.classList.toggle('disabled', !song.origId);
    u.syncPanel.classList.add('hidden');
    this.updateLabels();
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
    u.origHolder.innerHTML = '<div id="yt-orig"></div>';
    const vars = {
      autoplay: 1, controls: 0, disablekb: 1, fs: 0, rel: 0, playsinline: 1,
      iv_load_policy: 3, modestbranding: 1, cc_load_policy: 0, origin: location.origin,
    };

    // 곡을 빨리 넘길 때 이전 플레이어의 늦은 이벤트는 무시한다
    const mr = new YT.Player('yt-mr', {
      width: '100%', height: '100%', videoId: song.mrId, playerVars: vars,
      events: {
        onReady: () => {
          if (this.mr !== mr) return;
          this.mrReady = true;
          mr.unMute();
          mr.setVolume(100);
          mr.playVideo();
        },
        onStateChange: (e) => { if (this.mr === mr) this.onMrState(e.data); },
        onError: (e) => { if (this.mr === mr) this.showError(YT_ERRORS[e.data] || `재생 오류 (${e.data})`, true); },
      },
    });
    this.mr = mr;

    if (song.origId) {
      const orig = new YT.Player('yt-orig', {
        width: '320', height: '180', videoId: song.origId,
        playerVars: { ...vars, autoplay: 0, start: Math.max(0, Math.floor(song.origOffset)) },
        events: {
          onReady: () => {
            if (this.orig !== orig) return;
            this.origReady = true;
            orig.mute();
            orig.setVolume(100);
            if (this.origOn) orig.unMute();
            this.syncOriginal(true);
          },
          onError: (e) => {
            if (this.orig !== orig) return;
            this.orig = null;
            this.origReady = false;
            u.origBtn.classList.add('disabled');
            if (this.origOn) this.toggleOriginal(false);
            toast('원곡 영상: ' + (YT_ERRORS[e.data] || `재생 오류 (${e.data})`), 4000);
          },
        },
      });
      this.orig = orig;
    }

    const loop = () => { this.tick(); this.raf = requestAnimationFrame(loop); };
    this.raf = requestAnimationFrame(loop);
    this.syncTimer = setInterval(() => this.syncOriginal(false), 700);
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
      if (!this.counted) { this.counted = true; store.markPlayed(this.song.id); }
      this.playing = true;
      u.playBtn.textContent = '⏸';
      this.lastRaw = this.mr.getCurrentTime();
      this.lastRawAt = performance.now();
      this.syncOriginal(true);
      this.poke();
    } else if (s === 2) {
      this.playing = false;
      u.playBtn.textContent = '▶';
      if (this.orig && this.origReady) this.orig.pauseVideo();
      this.showControls();
    } else if (s === 3) {
      if (this.orig && this.origReady) this.orig.pauseVideo();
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

  /** 반주 기준 현재 시각(초). 화면 갱신용으로 보간한다. */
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

  // ---------- 원곡 ----------
  /** 원곡 플레이어를 반주와 같은 위치로 맞춘다 */
  syncOriginal(force) {
    const o = this.orig;
    if (!o || !this.origReady || !this.mrReady) return;
    const target = this.mrTime() + (this.song.origOffset || 0);
    const odur = o.getDuration ? o.getDuration() : 0;
    const ostate = o.getPlayerState ? o.getPlayerState() : -1;
    if (!this.playing || target < 0 || (odur && target >= odur - 0.2)) {
      if (ostate === 1 || ostate === 3) o.pauseVideo();
      return;
    }
    const cur = o.getCurrentTime ? o.getCurrentTime() : 0;
    const drift = cur - target;
    if (force || Math.abs(drift) > 0.3) o.seekTo(target + (ostate === 1 ? 0.05 : 0.25), true);
    if (ostate !== 1 && ostate !== 3) o.playVideo();
  }

  toggleOriginal(force) {
    if (!this.song) return;
    if (!this.song.origId || !this.orig) {
      toast('원곡 영상이 없습니다. 곡 편집에서 원곡을 넣어 주세요.', 3000);
      return;
    }
    this.origOn = force != null ? force : !this.origOn;
    // 반주 영상은 계속 재생(가사 진행), 소리만 바꾼다
    if (this.mr && this.mrReady) { if (this.origOn) this.mr.mute(); else this.mr.unMute(); }
    if (this.orig && this.origReady) { if (this.origOn) this.orig.unMute(); else this.orig.mute(); }
    this.ui.origBtn.classList.toggle('on', this.origOn);
    this.ui.origLabel.textContent = this.origOn ? '반주로' : '원곡';
    this.ui.badge.classList.toggle('show', this.origOn);
    if (this.origOn) this.syncOriginal(true);
  }

  adjustOrig(d) {
    const v = Math.round(((this.song.origOffset || 0) + d) * 10) / 10;
    store.updateSong(this.song.id, { origOffset: v });
    this.syncOriginal(true);
    this.updateLabels();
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
    setTimeout(() => this.syncOriginal(true), 150);
  }

  seekBy(d) { this.seek(this.mrTime() + d); }

  toggleSyncPanel(force) {
    const p = this.ui.syncPanel;
    const show = force != null ? force : p.classList.contains('hidden');
    p.classList.toggle('hidden', !show);
    this.updateLabels();
    this.poke();
  }

  updateLabels() {
    const s = this.song || {};
    const v = s.origOffset || 0;
    this.ui.origOff.textContent = (v > 0 ? '+' : '') + v.toFixed(1) + '초';
    const rep = store.settings().repeat;
    const pos = this.playlist.length > 1 ? ` · ${this.index + 1}/${this.playlist.length}곡` : '';
    this.ui.repeatInfo.textContent = `🔁 ${REPEAT_LABEL[rep]}${pos}`;
  }

  tick() {
    if (!this.song) return;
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
      if (this.playing && this.ui.syncPanel.classList.contains('hidden')) this.root.classList.remove('show-controls');
    }, 4000);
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
    if (s.mrId !== this.mrIdLoaded || s.origId !== this.origIdLoaded) { this.open(s); return; }
    this.song = s;
    this.ui.title.textContent = `${s.title}${s.artist ? ' - ' + s.artist : ''}`;
    this.updateLabels();
  }

  teardown() {
    cancelAnimationFrame(this.raf);
    clearInterval(this.syncTimer);
    clearTimeout(this.hideTimer);
    try { this.mr && this.mr.destroy(); } catch {}
    try { this.orig && this.orig.destroy(); } catch {}
    this.mr = this.orig = null;
    this.mrReady = this.origReady = false;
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
    if (!this.ui.syncPanel.classList.contains('hidden')) { this.toggleSyncPanel(false); return true; }
    this.close();
    return true;
  }
}
