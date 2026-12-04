// 효과음 (박수, 환호, 팡파레) — 음원 파일 없이 Web Audio로 합성한다.

let ctx = null;
function ac() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function noiseBuffer(c, seconds) {
  const buf = c.createBuffer(1, Math.floor(c.sampleRate * seconds), c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

function clapAt(c, when, gainVal = 0.6) {
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c, 0.12);
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 1000 + Math.random() * 1400;
  bp.Q.value = 0.9;
  const g = c.createGain();
  g.gain.setValueAtTime(0, when);
  g.gain.linearRampToValueAtTime(gainVal, when + 0.004);
  g.gain.exponentialRampToValueAtTime(0.001, when + 0.1);
  src.connect(bp).connect(g).connect(c.destination);
  src.start(when);
  src.stop(when + 0.13);
}

/** 여러 사람이 치는 박수 */
export function applause(seconds = 2.5, people = 7) {
  const c = ac();
  const now = c.currentTime + 0.02;
  for (let p = 0; p < people; p++) {
    const rate = 4 + Math.random() * 3;
    let t = now + Math.random() * 0.2;
    while (t < now + seconds) {
      const fade = 1 - (t - now) / seconds;
      clapAt(c, t, 0.25 + 0.35 * fade);
      t += 1 / rate + (Math.random() - 0.5) * 0.05;
    }
  }
}

/** 환호성: 필터를 움직이는 노이즈 + 휘파람 */
export function cheer(seconds = 3) {
  const c = ac();
  const now = c.currentTime + 0.02;
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c, seconds);
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = 1.2;
  bp.frequency.setValueAtTime(700, now);
  bp.frequency.linearRampToValueAtTime(1500, now + seconds * 0.3);
  bp.frequency.linearRampToValueAtTime(900, now + seconds);
  const g = c.createGain();
  g.gain.setValueAtTime(0, now);
  g.gain.linearRampToValueAtTime(0.5, now + 0.3);
  g.gain.linearRampToValueAtTime(0.35, now + seconds * 0.6);
  g.gain.linearRampToValueAtTime(0.0001, now + seconds);
  src.connect(bp).connect(g).connect(c.destination);
  src.start(now);
  // 휘파람
  const o = c.createOscillator();
  const og = c.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(1800, now + 0.3);
  o.frequency.exponentialRampToValueAtTime(3000, now + 0.7);
  o.frequency.exponentialRampToValueAtTime(2200, now + 1.0);
  og.gain.setValueAtTime(0, now + 0.3);
  og.gain.linearRampToValueAtTime(0.08, now + 0.4);
  og.gain.linearRampToValueAtTime(0, now + 1.05);
  o.connect(og).connect(c.destination);
  o.start(now + 0.3);
  o.stop(now + 1.1);
  applause(seconds, 5);
}

/** 점수 발표 팡파레 */
export function fanfare(good = true) {
  const c = ac();
  const now = c.currentTime + 0.05;
  const notes = good ? [523.25, 659.25, 783.99, 1046.5] : [392, 349.23, 329.63, 261.63];
  const lens = good ? [0.12, 0.12, 0.12, 0.6] : [0.2, 0.2, 0.2, 0.6];
  let t = now;
  notes.forEach((f, i) => {
    for (const mult of [1, 2]) {
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = mult === 1 ? 'square' : 'triangle';
      o.frequency.value = f * mult;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(mult === 1 ? 0.08 : 0.05, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + lens[i] + 0.1);
      o.connect(g).connect(c.destination);
      o.start(t);
      o.stop(t + lens[i] + 0.15);
    }
    t += lens[i];
  });
}

/** 드럼롤 (점수 집계 중) */
export function drumroll(seconds = 1.6) {
  const c = ac();
  const now = c.currentTime + 0.02;
  for (let t = 0; t < seconds; t += 0.045) {
    const src = c.createBufferSource();
    src.buffer = noiseBuffer(c, 0.05);
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2500;
    const g = c.createGain();
    const v = 0.15 + 0.25 * (t / seconds);
    g.gain.setValueAtTime(v, now + t);
    g.gain.exponentialRampToValueAtTime(0.001, now + t + 0.04);
    src.connect(lp).connect(g).connect(c.destination);
    src.start(now + t);
  }
}
