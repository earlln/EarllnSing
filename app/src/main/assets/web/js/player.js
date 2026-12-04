// 노래방 재생 화면
// - 반주(MR) 유튜브 영상 재생
// - 원곡 유튜브 영상을 소리 없이 같은 위치로 함께 재생해 두었다가, [원곡] 버튼을 누르면 소리를 켠다
// - 가사(LRC)를 시간에 맞춰 색이 차오르게 표시
// - 노래방 리모콘 기능: 일시정지/취소/처음부터/전주·간주 점프/앞뒤 이동/템포/음량/박수·환호/싱크 조절

import { el, $, fmtTime, toast, clamp } from './util.js';
import { parseLrc, sungLines, lineProgress, currentIndex, interludeTarget, toLrc, plainLines } from './lrc.js';
import * as store from './store.js';
import * as sfx from './sfx.js';
import { keepScreenOn, setImmersive } from './bridge.js';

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
  101: '영상 주인이 다른 앱에서의 재생을 막아 두었습니다. 다른 링크로 바꿔 주세요.',
  150: '영상 주인이 다른 앱에서의 재생을 막아 두었습니다. 다른 링크로 바꿔 주세요.',
  153: '유튜브가 재생을 거부했습니다(153). 앱을 최신 버전으로 업데이트해 주세요.',
};

const TEMPOS = [0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25];

export class KaraokePlayer {
  constructor(root, { onFinished, onRequestKeypad, onRequestQueue, onEditSong }) {
    this.root = root;
    this.onFinished = onFinished;
    this.onRequestKeypad = onRequestKeypad;
    this.onRequestQueue = onRequestQueue;
    this.onEditSong = onEditSong;
    this.song = null;
    this.mr = null;
    this.orig = null;
    this.mrReady = false;
    this.origReady = false;
    this.playing = false;
    this.origOn = false;
    this.rate = 1;
    this.lastRaw = 0;
    this.lastRawAt = 0;
    this.est = 0;
    this.raf = 0;
    this.syncTimer = 0;
    this.hideTimer = 0;
    this.finishing = false;
    this.tapSync = null;
    this.lines = [];
    this.allLines = [];
    this.buildDom();
  }

  // ---------- 화면 구성 ----------
  buildDom() {
    const r = this.root;
    r.innerHTML = '';
    const btn = (label, cls, onclick, title) => el(`button.rc${cls ? '.' + cls : ''}`, { onclick: (e) => { e.stopPropagation(); onclick(e); this.poke(); }, title: title || label, type: 'button' }, label);

    this.ui = {};
    const u = this.ui;
    u.stage = el('div.stage', { onclick: () => this.toggleControls() });
    u.video = el('div.video-wrap', {}, [el('div', { id: 'yt-mr' })]);
    u.origHolder = el('div.orig-holder', {}, [el('div', { id: 'yt-orig' })]);
    u.top = el('div.p-top', {}, [
      (u.title = el('div.p-title')),
      (u.next = el('div.p-next')),
    ]);
    u.time = el('div.p-time');
    u.badge = el('div.orig-badge', {}, '🎤 원곡 재생 중');
    u.countdown = el('div.countdown');
    u.lineA = this.makeLine('a');
    u.lineB = this.makeLine('b');
    u.interlude = el('div.interlude', {}, '♪ 간주 중 ♪');
    u.lyrics = el('div.lyrics', {}, [u.countdown, u.interlude, u.lineA.wrap, u.lineB.wrap]);
    u.message = el('div.p-message');
    u.loading = el('div.p-loading', {}, '불러오는 중…');

    u.progress = el('div.p-progress', {}, [(u.progressBar = el('div.p-progress-bar'))]);
    u.progress.addEventListener('click', (e) => {
      e.stopPropagation();
      const rect = u.progress.getBoundingClientRect();
      const dur = this.duration();
      if (dur) this.seek(((e.clientX - rect.left) / rect.width) * dur);
    });

    u.playBtn = btn('⏸', 'big', () => this.togglePlay(), '일시정지/재생');
    u.origBtn = el('button.orig-float', { type: 'button', title: '가수 노래 함께 듣기', onclick: (e) => { e.stopPropagation(); this.toggleOriginal(); } }, [el('span.of-icon', {}, '🎤'), el('span.of-label', {}, '원곡')]);
    u.tempoLabel = el('span.rc-val', {}, '1.0');
    u.volLabel = el('span.rc-val', {}, '100');

    u.controls = el('div.controls', { onclick: (e) => e.stopPropagation() }, [
      el('div.rc-row', {}, [
        btn('⏹ 취소', 'danger', () => this.cancel(), '노래 중지'),
        btn('⏮ 처음', '', () => this.seek(0), '처음부터'),
        btn('⏪ 10초', '', () => this.seekBy(-10)),
        u.playBtn,
        btn('10초 ⏩', '', () => this.seekBy(10)),
        btn('⏭ 간주점프', 'accent', () => this.jumpInterlude(), '전주/간주 점프'),
      ]),
      el('div.rc-row', {}, [
        el('div.rc-group', {}, [el('span.rc-label', {}, '템포'), btn('－', 'sm', () => this.changeTempo(-1)), u.tempoLabel, btn('＋', 'sm', () => this.changeTempo(1))]),
        el('div.rc-group', {}, [el('span.rc-label', {}, '반주 음량'), btn('－', 'sm', () => this.changeVolume(-10)), u.volLabel, btn('＋', 'sm', () => this.changeVolume(10))]),
        btn('👏 박수', '', () => sfx.applause()),
        btn('🎉 환호', '', () => sfx.cheer()),
        btn('🔢 예약', '', () => this.onRequestKeypad && this.onRequestKeypad()),
        btn('📋 예약목록', '', () => this.onRequestQueue && this.onRequestQueue()),
        btn('⏭ 다음곡', '', () => this.finish(false)),
        btn('⚙ 싱크', '', () => this.toggleSyncPanel()),
        (u.viewBtn = btn('🖥 화면', '', () => this.cycleView())),
      ]),
    ]);

    u.syncPanel = this.buildSyncPanel();
    u.tapPanel = el('div.tap-panel.hidden', { onclick: (e) => e.stopPropagation() });
    u.score = el('div.score-overlay.hidden');

    u.stage.append(u.video, u.origHolder, u.top, u.time, u.badge, u.lyrics, u.message, u.loading, u.progress, u.origBtn, u.controls, u.syncPanel, u.tapPanel, u.score);
    r.append(u.stage);
  }

  makeLine(slot) {
    const base = el('span.l-base');
    const fill = el('span.l-fill');
    const wrap = el(`div.l-line.l-${slot}`, {}, [base, fill]);
    return { wrap, base, fill, key: null };
  }

  buildSyncPanel() {
    const mk = (label, fn) => el('button.rc.sm', { type: 'button', onclick: (e) => { e.stopPropagation(); fn(); } }, label);
    this.ui.lyrOff = el('span.rc-val');
    this.ui.origOff = el('span.rc-val');
    this.ui.origVol = el('span.rc-val');
    return el('div.sync-panel.hidden', { onclick: (e) => e.stopPropagation() }, [
      el('div.sp-title', {}, '싱크 조절 (곡마다 저장됩니다)'),
      el('div.sp-row', {}, [
        el('span.sp-label', {}, '가사'),
        mk('－0.5', () => this.adjustLyrics(-0.5)), mk('－0.1', () => this.adjustLyrics(-0.1)),
        this.ui.lyrOff,
        mk('＋0.1', () => this.adjustLyrics(0.1)), mk('＋0.5', () => this.adjustLyrics(0.5)),
      ]),
      el('div.sp-hint', {}, '가사가 노래보다 늦게 바뀌면 ＋, 빨리 바뀌면 －'),
      el('div.sp-row', {}, [
        el('span.sp-label', {}, '원곡'),
        mk('－0.5', () => this.adjustOrig(-0.5)), mk('－0.1', () => this.adjustOrig(-0.1)),
        this.ui.origOff,
        mk('＋0.1', () => this.adjustOrig(0.1)), mk('＋0.5', () => this.adjustOrig(0.5)),
      ]),
      el('div.sp-hint', {}, '원곡이 반주보다 늦게 들리면 ＋, 먼저 들리면 －'),
      el('div.sp-row', {}, [
        el('span.sp-label', {}, '원곡 음량'),
        mk('－', () => this.changeOrigVolume(-10)), this.ui.origVol, mk('＋', () => this.changeOrigVolume(10)),
        el('button.rc.sm', { type: 'button', onclick: (e) => { e.stopPropagation(); this.toggleOrigMode(); } }, (this.ui.modeLabel = el('span'))),
      ]),
      el('div.sp-row', {}, [
        mk('✍ 가사 탭 싱크', () => this.startTapSync()),
        mk('✏ 곡 편집', () => { this.pause(); this.onEditSong && this.onEditSong(this.song); }),
        mk('닫기', () => this.toggleSyncPanel(false)),
      ]),
    ]);
  }

  // ---------- 곡 시작/종료 ----------
  async open(song) {
    this.close(true);
    this.song = song;
    this.finishing = false;
    this.origOn = false;
    this.rate = song.tempo || 1;
    this.mrReady = this.origReady = false;
    this.est = this.lastRaw = 0;
    this.lastRawAt = performance.now();
    this.root.classList.remove('hidden');
    document.body.classList.add('playing');
    keepScreenOn(true);
    setImmersive(true);

    this.loadLyrics();
    this.applyView();
    this.updateLabels();
    this.ui.title.textContent = `${song.no}  ${song.title}${song.artist ? ' - ' + song.artist : ''}`;
    this.ui.loading.classList.remove('hidden');
    this.ui.message.textContent = '';
    this.ui.score.classList.add('hidden');
    this.ui.tapPanel.classList.add('hidden');
    this.ui.badge.classList.remove('show');
    this.ui.origBtn.classList.toggle('disabled', !song.origId);
    this.renderNext();
    this.showControls();

    let YT;
    try {
      YT = await loadYouTubeApi();
    } catch (e) {
      this.showError(e.message);
      return;
    }
    if (this.song !== song) return;

    // 이전 iframe 자리 재생성
    this.ui.video.innerHTML = '<div id="yt-mr"></div>';
    this.ui.origHolder.innerHTML = '<div id="yt-orig"></div>';

    const vars = {
      autoplay: 1, controls: 0, disablekb: 1, fs: 0, rel: 0, playsinline: 1,
      iv_load_policy: 3, modestbranding: 1, cc_load_policy: 0, origin: location.origin,
    };
    this.mr = new YT.Player('yt-mr', {
      width: '100%', height: '100%', videoId: song.mrId, playerVars: vars,
      events: {
        onReady: () => {
          this.mrReady = true;
          this.mr.setVolume(store.settings().mrVolume);
          this.mr.unMute();
          this.mr.setPlaybackRate(this.rate);
          this.mr.playVideo();
        },
        onStateChange: (e) => this.onMrState(e.data),
        onError: (e) => this.showError(YT_ERRORS[e.data] || `재생 오류 (${e.data})`),
      },
    });

    if (song.origId) {
      this.orig = new YT.Player('yt-orig', {
        width: '320', height: '180', videoId: song.origId,
        playerVars: { ...vars, autoplay: 0, start: Math.max(0, Math.floor(song.origOffset)) },
        events: {
          onReady: () => {
            this.origReady = true;
            this.orig.mute();
            this.orig.setVolume(store.settings().originalVolume);
            this.syncOriginal(true);
          },
          onError: (e) => {
            this.orig = null;
            this.ui.origBtn.classList.add('disabled');
            toast('원곡 영상: ' + (YT_ERRORS[e.data] || `재생 오류 (${e.data})`), 4000);
          },
        },
      });
    }

    cancelAnimationFrame(this.raf);
    const loop = () => { this.tick(); this.raf = requestAnimationFrame(loop); };
    this.raf = requestAnimationFrame(loop);
    clearInterval(this.syncTimer);
    this.syncTimer = setInterval(() => this.syncOriginal(false), 700);
  }

  showError(msg) {
    this.ui.loading.classList.add('hidden');
    this.ui.message.innerHTML = '';
    this.ui.message.append(
      el('div', {}, '⚠ ' + msg),
      el('div.p-msg-actions', {}, [
        el('button.rc', { type: 'button', onclick: (e) => { e.stopPropagation(); this.onEditSong && this.onEditSong(this.song); } }, '곡 편집'),
        el('button.rc', { type: 'button', onclick: (e) => { e.stopPropagation(); this.finish(false); } }, '다음 곡'),
        el('button.rc', { type: 'button', onclick: (e) => { e.stopPropagation(); this.cancel(); } }, '닫기'),
      ]),
    );
  }

  onMrState(s) {
    // -1 미시작, 0 종료, 1 재생, 2 일시정지, 3 버퍼링, 5 대기
    if (s === 1) {
      this.ui.loading.classList.add('hidden');
      if (!this.playing) store.markPlayed(this.song.id);
      this.playing = true;
      this.ui.playBtn.textContent = '⏸';
      this.lastRaw = this.mr.getCurrentTime();
      this.lastRawAt = performance.now();
      this.syncOriginal(true);
    } else if (s === 2) {
      this.playing = false;
      this.ui.playBtn.textContent = '▶';
      this.showControls();
      if (this.orig && this.origReady) this.orig.pauseVideo();
    } else if (s === 3) {
      if (this.orig && this.origReady) this.orig.pauseVideo();
    } else if (s === 0) {
      this.playing = false;
      if (this.tapSync) { this.finishTapSync(); return; }
      this.finish(true);
    }
  }

  /** 반주 기준 현재 시각(초). 화면을 부드럽게 갱신하기 위해 보간한다. */
  mrTime() {
    if (!this.mr || !this.mrReady || !this.mr.getCurrentTime) return 0;
    const raw = this.mr.getCurrentTime() || 0;
    const now = performance.now();
    if (raw !== this.lastRaw) { this.lastRaw = raw; this.lastRawAt = now; }
    let est = this.playing ? this.lastRaw + ((now - this.lastRawAt) / 1000) * this.rate : this.lastRaw;
    // 갱신 주기 사이에 너무 앞서가지 않도록 제한
    est = Math.min(est, this.lastRaw + 0.6);
    if (this.playing && est < this.est && this.est - est < 0.3) est = this.est;
    this.est = est;
    return est;
  }

  /** 가사 시간 = 반주 시간 + 이 값 */
  lyricShift() {
    const s = this.song || {};
    return (s.lyricsOffset || 0) + (s.lyricsFromOrig ? s.origOffset || 0 : 0);
  }

  duration() {
    return this.mr && this.mrReady && this.mr.getDuration ? this.mr.getDuration() || 0 : 0;
  }

  // ---------- 원곡 동기화 ----------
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
    if (o.getPlaybackRate && o.getPlaybackRate() !== this.rate) o.setPlaybackRate(this.rate);
    const cur = o.getCurrentTime ? o.getCurrentTime() : 0;
    const drift = cur - target;
    if (force || Math.abs(drift) > 0.3 || ostate !== 1) {
      if (force || Math.abs(drift) > 0.3) o.seekTo(target + (ostate === 1 ? 0.05 : 0.25), true);
      if (ostate !== 1 && ostate !== 3) o.playVideo();
    }
  }

  toggleOriginal(force) {
    if (!this.song) return;
    if (!this.song.origId || !this.orig) {
      toast('원곡 링크가 없습니다. 곡 편집에서 원곡 유튜브 링크를 넣어 주세요.', 3500);
      return;
    }
    this.origOn = force != null ? force : !this.origOn;
    this.applyAudioMix();
    this.ui.origBtn.classList.toggle('on', this.origOn);
    this.ui.badge.classList.toggle('show', this.origOn);
    if (this.origOn) this.syncOriginal(true);
  }

  applyAudioMix() {
    const st = store.settings();
    if (this.mr && this.mrReady) {
      const mrVol = this.origOn && st.originalMode === 'solo' ? 0 : st.mrVolume;
      this.mr.setVolume(mrVol);
    }
    if (this.orig && this.origReady) {
      this.orig.setVolume(st.originalVolume);
      if (this.origOn) this.orig.unMute();
      else this.orig.mute();
    }
  }

  // ---------- 리모콘 동작 ----------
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
    this.lastRaw = this.est = sec;
    this.lastRawAt = performance.now();
    setTimeout(() => this.syncOriginal(true), 150);
  }

  seekBy(d) { this.seek(this.mrTime() + d); }

  /** 전주/간주 점프: 가사 타이밍으로 다음 노래 시작 4초 전으로 이동 */
  jumpInterlude() {
    const off = this.lyricShift();
    const L = this.mrTime() + off;
    if (!this.lines.length) {
      toast('가사 타이밍이 없어 15초 앞으로 이동합니다');
      this.seekBy(15);
      return;
    }
    const target = interludeTarget(this.lines, L, store.settings().interludeMinGap);
    if (target == null) {
      toast('지금은 간주 구간이 아닙니다');
      return;
    }
    this.seek(target - off);
    toast('간주 점프');
  }

  changeTempo(dir) {
    let i = TEMPOS.findIndex((t) => Math.abs(t - this.rate) < 0.001);
    if (i < 0) i = TEMPOS.indexOf(1);
    i = clamp(i + dir, 0, TEMPOS.length - 1);
    this.rate = TEMPOS[i];
    if (this.mr && this.mrReady) {
      this.mr.setPlaybackRate(this.rate);
      // 유튜브가 지원하지 않는 배속이면 실제 적용된 값으로 맞춘다
      setTimeout(() => {
        if (!this.mr || !this.mr.getPlaybackRate) return;
        const actual = this.mr.getPlaybackRate();
        if (actual && Math.abs(actual - this.rate) > 0.001) {
          this.rate = actual;
          this.updateLabels();
          toast(`이 영상은 ${actual}배속까지만 지원합니다`);
        }
        store.updateSong(this.song.id, { tempo: this.rate });
      }, 300);
    }
    if (this.orig && this.origReady) this.orig.setPlaybackRate(this.rate);
    this.updateLabels();
  }

  changeVolume(d) {
    const v = clamp(store.settings().mrVolume + d, 0, 100);
    store.updateSettings({ mrVolume: v });
    this.applyAudioMix();
    this.updateLabels();
  }

  changeOrigVolume(d) {
    const v = clamp(store.settings().originalVolume + d, 0, 100);
    store.updateSettings({ originalVolume: v });
    this.applyAudioMix();
    this.updateLabels();
  }

  toggleOrigMode() {
    const mode = store.settings().originalMode === 'mix' ? 'solo' : 'mix';
    store.updateSettings({ originalMode: mode });
    this.applyAudioMix();
    this.updateLabels();
  }

  adjustLyrics(d) {
    const v = Math.round(((this.song.lyricsOffset || 0) + d) * 10) / 10;
    store.updateSong(this.song.id, { lyricsOffset: v });
    this.updateLabels();
  }

  adjustOrig(d) {
    const v = Math.round(((this.song.origOffset || 0) + d) * 10) / 10;
    store.updateSong(this.song.id, { origOffset: v });
    this.syncOriginal(true);
    this.updateLabels();
  }

  cycleView() {
    const order = ['both', 'lyrics', 'video'];
    const cur = store.settings().viewMode;
    const next = order[(order.indexOf(cur) + 1) % order.length];
    store.updateSettings({ viewMode: next });
    this.applyView();
    toast({ both: '영상 + 가사', lyrics: '가사만 크게', video: '영상만 (영상 속 가사 사용)' }[next]);
  }

  applyView() {
    const mode = store.settings().viewMode;
    this.root.dataset.view = mode;
    this.root.style.setProperty('--lyric-fill', store.settings().lyricColor);
  }

  toggleSyncPanel(force) {
    const p = this.ui.syncPanel;
    const show = force != null ? force : p.classList.contains('hidden');
    p.classList.toggle('hidden', !show);
    this.updateLabels();
  }

  updateLabels() {
    const st = store.settings();
    const s = this.song || {};
    this.ui.tempoLabel.textContent = this.rate.toFixed(2).replace(/0$/, '');
    this.ui.volLabel.textContent = String(st.mrVolume);
    const sign = (v) => (v > 0 ? '+' : '') + (v || 0).toFixed(1) + '초';
    this.ui.lyrOff.textContent = sign(s.lyricsOffset);
    this.ui.origOff.textContent = sign(s.origOffset);
    this.ui.origVol.textContent = String(st.originalVolume);
    this.ui.modeLabel.textContent = st.originalMode === 'mix' ? '방식: 반주+원곡' : '방식: 원곡만';
  }

  renderNext() {
    const q = store.queue();
    const nextSong = q.length ? store.getSong(q[0].songId) : null;
    this.ui.next.textContent = nextSong ? `다음 곡 ▸ ${nextSong.no} ${nextSong.title}` + (q.length > 1 ? ` 외 ${q.length - 1}곡` : '') : '';
  }

  // ---------- 컨트롤 표시 ----------
  showControls() {
    this.root.classList.add('show-controls');
    this.poke();
  }

  poke() {
    clearTimeout(this.hideTimer);
    if (!store.settings().autoHideControls) return;
    this.hideTimer = setTimeout(() => {
      const panelsOpen = !this.ui.syncPanel.classList.contains('hidden') || !this.ui.tapPanel.classList.contains('hidden');
      if (this.playing && !panelsOpen) this.root.classList.remove('show-controls');
    }, 5000);
  }

  toggleControls() {
    if (this.root.classList.contains('show-controls')) {
      clearTimeout(this.hideTimer);
      this.root.classList.remove('show-controls');
    } else this.showControls();
  }

  // ---------- 가사 ----------
  loadLyrics() {
    const parsed = parseLrc(this.song.lyrics);
    this.allLines = parsed.lines;
    this.lines = sungLines(parsed);
    this.ui.lineA.key = this.ui.lineB.key = null;
    this.root.classList.toggle('no-lyrics', this.lines.length === 0);
  }

  setLine(slot, line, progress) {
    const key = line ? line.t + '|' + line.text : null;
    if (slot.key !== key) {
      slot.key = key;
      slot.base.textContent = line ? line.text : '';
      slot.fill.textContent = line ? line.text : '';
    }
    const p = clamp(progress || 0, 0, 1);
    slot.fill.style.clipPath = `inset(-20% ${(100 - p * 100).toFixed(2)}% -20% -2%)`;
    slot.wrap.classList.toggle('active', p > 0 && p < 1);
  }

  renderLyrics(L) {
    const u = this.ui;
    const lines = this.lines;
    if (!lines.length) {
      this.setLine(u.lineA, null, 0);
      this.setLine(u.lineB, null, 0);
      u.countdown.textContent = '';
      u.interlude.classList.remove('show');
      return;
    }
    const ci = currentIndex(lines, L);
    const cur = ci >= 0 ? lines[ci] : null;
    const next = lines[ci + 1];
    const gapLong = next && (!cur || L > cur.end + 0.3) && next.t - L > 5;
    const lead = next ? next.t - L : Infinity;

    let first; // 화면에 보여줄 첫 줄 인덱스
    if (gapLong) first = -1; // 간주 중: 줄 숨김
    else if (!cur || L > cur.end + 0.3) first = ci + 1; // 다음 줄 대기
    else first = ci;

    // 전주/간주 표시
    const inIntro = ci < 0 && lead > 5;
    u.interlude.textContent = inIntro ? '♪ 전주 중 ♪' : '♪ 간주 중 ♪';
    u.interlude.classList.toggle('show', gapLong && L > 0.5);

    // 카운트다운 (다음 줄 4초 전부터 ●●●●)
    if (next && lead <= 4.2 && lead > 0 && (!cur || L > cur.end)) {
      u.countdown.textContent = '●'.repeat(Math.ceil(lead)).padEnd(4, '○');
      u.countdown.classList.add('show');
    } else u.countdown.classList.remove('show');

    if (first < 0) {
      this.setLine(u.lineA, null, 0);
      this.setLine(u.lineB, null, 0);
      return;
    }
    // 노래방처럼 위/아래 두 줄을 번갈아 사용 (짝수 줄 = 위, 홀수 줄 = 아래)
    const a = lines[first];
    const b = lines[first + 1];
    const slotFor = (i) => (i % 2 === 0 ? u.lineA : u.lineB);
    if (a) this.setLine(slotFor(first), a, lineProgress(a, L));
    if (b) this.setLine(slotFor(first + 1), b, lineProgress(b, L));
    else this.setLine(slotFor(first + 1), null, 0);
  }

  tick() {
    if (!this.song) return;
    const t = this.mrTime();
    const dur = this.duration();
    this.ui.time.textContent = `${fmtTime(t)} / ${fmtTime(dur)}`;
    this.ui.progressBar.style.width = dur ? `${(t / dur) * 100}%` : '0';
    const L = t + this.lyricShift();
    if (this.tapSync) this.renderTapSync(t);
    else this.renderLyrics(L);
  }

  // ---------- 가사 탭 싱크 (가사를 들으며 줄마다 탭해서 타이밍 기록) ----------
  startTapSync() {
    const texts = plainLines(this.song.lyrics);
    if (!texts.length) {
      toast('먼저 곡 편집에서 가사 글자를 붙여넣어 주세요', 3500);
      return;
    }
    this.toggleSyncPanel(false);
    this.tapSync = { texts, idx: 0, entries: [] };
    store.updateSong(this.song.id, { lyricsOffset: 0, lyricsFromOrig: false });
    this.song = store.getSong(this.song.id);
    const p = this.ui.tapPanel;
    p.innerHTML = '';
    const mk = (label, cls, fn) => el(`button.rc${cls}`, { type: 'button', onclick: (e) => { e.stopPropagation(); fn(); } }, label);
    this.ui.tapCur = el('div.tap-cur');
    this.ui.tapNext = el('div.tap-next');
    this.ui.tapInfo = el('div.tap-info');
    p.append(
      el('div.sp-title', {}, '가사 탭 싱크: 각 줄을 부르기 시작할 때 [탭]을 누르세요'),
      this.ui.tapInfo, this.ui.tapCur, this.ui.tapNext,
      el('div.sp-row', {}, [
        mk('↩ 되돌리기', '.sm', () => this.tapUndo()),
        mk('♪ 간주 시작', '.sm', () => this.tapGap()),
        mk('✔ 저장', '.sm.accent', () => this.finishTapSync()),
        mk('✖ 취소', '.sm', () => this.cancelTapSync()),
      ]),
      mk('탭', '.tap-big', () => this.tap()),
    );
    p.classList.remove('hidden');
    this.seek(0);
    if (this.mr && this.mrReady) this.mr.playVideo();
    this.showControls();
  }

  tap() {
    const ts = this.tapSync;
    if (!ts || ts.idx >= ts.texts.length) return;
    ts.entries.push({ t: Math.max(0, this.mrTime() - 0.15), text: ts.texts[ts.idx] });
    ts.idx++;
    if (ts.idx >= ts.texts.length) toast('마지막 줄입니다. 끝나면 [저장]을 누르세요');
  }

  tapGap() {
    const ts = this.tapSync;
    if (!ts) return;
    ts.entries.push({ t: this.mrTime(), text: '' });
  }

  tapUndo() {
    const ts = this.tapSync;
    if (!ts || !ts.entries.length) return;
    const e = ts.entries.pop();
    if (e.text) ts.idx--;
    this.seek(Math.max(0, e.t - 3));
  }

  renderTapSync() {
    const ts = this.tapSync;
    this.ui.tapInfo.textContent = `${ts.idx} / ${ts.texts.length} 줄`;
    this.ui.tapCur.textContent = ts.idx > 0 ? '▶ ' + ts.texts[ts.idx - 1] : '(아직 시작 전)';
    this.ui.tapNext.textContent = ts.idx < ts.texts.length ? '다음: ' + ts.texts[ts.idx] : '(끝)';
    this.setLine(this.ui.lineA, null, 0);
    this.setLine(this.ui.lineB, null, 0);
  }

  finishTapSync() {
    const ts = this.tapSync;
    if (!ts) return;
    this.tapSync = null;
    this.ui.tapPanel.classList.add('hidden');
    if (ts.entries.length) {
      // 마지막 줄 뒤에 끝 표시
      const last = ts.entries[ts.entries.length - 1];
      const entries = [...ts.entries];
      if (last.text) entries.push({ t: last.t + Math.max(2, last.text.length * 0.4), text: '' });
      // 탭하지 않은 나머지 줄은 시간 없이 버리지 않도록 뒤에 붙인다
      const rest = ts.texts.slice(ts.idx);
      let t = entries[entries.length - 1].t + 1;
      for (const text of rest) { entries.push({ t, text }); t += 3; }
      store.updateSong(this.song.id, { lyrics: toLrc(entries), lyricsOffset: 0, lyricsFromOrig: false });
      this.song = store.getSong(this.song.id);
      this.loadLyrics();
      toast('가사 타이밍을 저장했습니다');
    }
  }

  cancelTapSync() {
    this.tapSync = null;
    this.ui.tapPanel.classList.add('hidden');
  }

  // ---------- 종료/점수 ----------
  async finish(natural) {
    if (this.finishing || !this.song) return;
    this.finishing = true;
    this.pause();
    if (this.orig && this.origReady) this.orig.pauseVideo();
    if (natural && store.settings().showScore) await this.showScore();
    this.onFinished && this.onFinished({ natural });
  }

  cancel() {
    this.close();
    this.onFinished && this.onFinished({ natural: false, cancelled: true });
  }

  showScore() {
    return new Promise((resolve) => {
      const o = this.ui.score;
      // 마이크를 쓰지 않으므로 재미용 점수 (높은 점수가 잘 나오도록)
      const r = Math.random();
      const score = r < 0.08 ? 100 : Math.round(72 + Math.pow(Math.random(), 0.6) * 27);
      const msg = score === 100 ? '축하합니다! 100점! 가수 데뷔하세요 🎉'
        : score >= 95 ? '노래 실력이 대단하시네요!'
          : score >= 88 ? '잘 부르셨어요! 앵콜~'
            : score >= 80 ? '좋아요! 조금만 더 연습하면 완벽!'
              : '분위기는 최고였어요!';
      o.innerHTML = '';
      const num = el('div.score-num', {}, '00');
      o.append(el('div.score-label', {}, '점수'), num, el('div.score-msg', {}, ''));
      o.classList.remove('hidden');
      sfx.drumroll(1.6);
      const start = performance.now();
      const spin = () => {
        const e = performance.now() - start;
        if (e < 1600) {
          num.textContent = String(Math.floor(Math.random() * 100)).padStart(2, '0');
          requestAnimationFrame(spin);
        } else {
          num.textContent = String(score);
          o.querySelector('.score-msg').textContent = msg;
          sfx.fanfare(score >= 80);
          if (score >= 95) sfx.cheer(2.5);
          else sfx.applause(2);
          setTimeout(() => { o.classList.add('hidden'); resolve(); }, 3500);
        }
      };
      requestAnimationFrame(spin);
      o.onclick = (e) => { e.stopPropagation(); o.classList.add('hidden'); resolve(); };
    });
  }

  /** 재생 화면을 닫는다. keepVisible=true면 다음 곡을 위해 화면은 유지 */
  close(keepVisible = false) {
    cancelAnimationFrame(this.raf);
    clearInterval(this.syncTimer);
    clearTimeout(this.hideTimer);
    try { this.mr && this.mr.destroy(); } catch {}
    try { this.orig && this.orig.destroy(); } catch {}
    this.mr = this.orig = null;
    this.mrReady = this.origReady = false;
    this.playing = false;
    this.tapSync = null;
    if (!keepVisible) {
      this.song = null;
      this.root.classList.add('hidden');
      document.body.classList.remove('playing');
      keepScreenOn(false);
      setImmersive(false);
    }
  }

  /** 곡 정보가 바뀌었을 때(편집 후) 다시 읽기 */
  refreshSong() {
    if (!this.song) return;
    const s = store.getSong(this.song.id);
    if (!s) return;
    const changedVideo = s.mrId !== this.song.mrId || s.origId !== this.song.origId;
    this.song = s;
    if (changedVideo) { this.open(s); return; }
    this.loadLyrics();
    this.updateLabels();
    this.ui.title.textContent = `${s.no}  ${s.title}${s.artist ? ' - ' + s.artist : ''}`;
  }

  isOpen() { return !this.root.classList.contains('hidden'); }

  /** 뒤로가기 처리. 처리했으면 true */
  handleBack() {
    if (!this.isOpen()) return false;
    if (!this.ui.syncPanel.classList.contains('hidden')) { this.toggleSyncPanel(false); return true; }
    if (this.tapSync) { this.cancelTapSync(); return true; }
    this.cancel();
    return true;
  }
}
