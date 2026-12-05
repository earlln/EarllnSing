// 테스트용 가짜 YouTube IFrame API. 실제 iframe 대신 시간만 흘러가는 플레이어를 만든다.
(function () {
  window.__ytlog = [];
  const players = [];
  window.__ytPlayers = players;
  class Player {
    constructor(elId, opts) {
      this.opts = opts;
      this.videoId = opts.videoId;
      this.state = -1;
      this.base = (opts.playerVars && opts.playerVars.start) || 0;
      this.startedAt = 0;
      this.rate = 1;
      this.vol = 100;
      this.muted = false;
      this.dur = window.__mockDuration || 40;
      const host = document.getElementById(elId);
      this.node = document.createElement('div');
      this.node.className = 'mock-video';
      this.node.style.cssText = 'width:100%;height:100%;background:linear-gradient(135deg,#123,#315);color:#fff;display:flex;align-items:center;justify-content:center;font:20px sans-serif';
      this.node.textContent = 'MOCK VIDEO ' + this.videoId;
      host.replaceWith(this.node);
      players.push(this);
      setTimeout(() => {
        if (String(this.videoId).startsWith('ERR')) { opts.events.onError && opts.events.onError({ data: 150 }); return; }
        opts.events.onReady && opts.events.onReady({ target: this });
        if (opts.playerVars && opts.playerVars.autoplay) this.playVideo();
      }, 100);
      this.timer = setInterval(() => {
        if (this.state === 1 && this.getCurrentTime() >= this.dur) {
          this.base = this.dur; this.setState(0);
        }
      }, 100);
    }
    log(m, a) { window.__ytlog.push([this.videoId, m, a]); }
    setState(s) { this.state = s; this.opts.events.onStateChange && this.opts.events.onStateChange({ data: s, target: this }); }
    getCurrentTime() { return this.state === 1 ? Math.min(this.dur, this.base + (performance.now() - this.startedAt) / 1000 * this.rate) : this.base; }
    playVideo() { this.log('play'); if (this.state === 1) return; this.startedAt = performance.now(); this.setState(1); }
    pauseVideo() { this.log('pause'); if (this.state !== 1) return; this.base = this.getCurrentTime(); this.setState(2); }
    seekTo(t) { this.log('seek', t); this.base = Math.max(0, t); this.startedAt = performance.now(); }
    setVolume(v) { this.log('vol', v); this.vol = v; }
    mute() { this.log('mute'); this.muted = true; }
    unMute() { this.log('unmute'); this.muted = false; }
    isMuted() { return this.muted; }
    setPlaybackRate(r) { this.log('rate', r); this.base = this.getCurrentTime(); this.startedAt = performance.now(); this.rate = r; }
    getPlaybackRate() { return this.rate; }
    setOption(...a) { this.log('setOption', a.map((x) => typeof x === 'object' ? JSON.stringify(x) : x).join(',')); }
    loadModule(m) { this.log('load', m); }
    getOption(mod, opt) { if (mod === 'captions' && opt === 'tracklist') return window.__mockTracks || [{ languageCode: 'ko', kind: 'asr' }, { languageCode: 'ko', kind: '' }]; }
    unloadModule(m) { this.log('unload', m); }
    getDuration() { return this.dur; }
    getPlayerState() { return this.state; }
    destroy() { this.log('destroy'); clearInterval(this.timer); this.node.remove(); }
  }
  window.YT = { Player, PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2 } };
  setTimeout(() => window.onYouTubeIframeAPIReady && window.onYouTubeIframeAPIReady(), 0);
})();
