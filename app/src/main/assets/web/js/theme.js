// 주간/야간 화면 테마: 일출·일몰 시각에 맞춰 밝은 화면/어두운 화면을 자동으로 바꾼다.
// 위치 권한 없이 대한민국(서울) 기준으로 계산한다. (지역 차이는 수 분 정도)

import * as store from './store.js';
import { setStatusBarLight } from './bridge.js';

const LAT = 37.5665;
const LNG = 126.978;

// ---- 일출·일몰 계산 (NOAA/SunCalc 방식 간략판) ----
const rad = Math.PI / 180;
const DAY_MS = 86400000;
const J1970 = 2440588;
const J2000 = 2451545;
const J0 = 0.0009;
const OBLIQUITY = rad * 23.4397;

const toJulian = (date) => date.valueOf() / DAY_MS - 0.5 + J1970;
const fromJulian = (j) => new Date((j + 0.5 - J1970) * DAY_MS);
const toDays = (date) => toJulian(date) - J2000;
const solarMeanAnomaly = (d) => rad * (357.5291 + 0.98560028 * d);
const eclipticLongitude = (M) => {
  const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  return M + C + rad * 102.9372 + Math.PI;
};
const declination = (l) => Math.asin(Math.sin(OBLIQUITY) * Math.sin(l));
const julianCycle = (d, lw) => Math.round(d - J0 - lw / (2 * Math.PI));
const approxTransit = (Ht, lw, n) => J0 + (Ht + lw) / (2 * Math.PI) + n;
const solarTransitJ = (ds, M, L) => J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
const hourAngle = (h, phi, d) => Math.acos((Math.sin(h) - Math.sin(phi) * Math.sin(d)) / (Math.cos(phi) * Math.cos(d)));

/** 해당 날짜의 일출·일몰 시각 (Date) */
export function sunTimes(date = new Date(), lat = LAT, lng = LNG) {
  const lw = rad * -lng;
  const phi = rad * lat;
  const d = toDays(date);
  const n = julianCycle(d, lw);
  const ds = approxTransit(0, lw, n);
  const M = solarMeanAnomaly(ds);
  const L = eclipticLongitude(M);
  const dec = declination(L);
  const Jnoon = solarTransitJ(ds, M, L);
  const w = hourAngle(-0.833 * rad, phi, dec);
  const Jset = solarTransitJ(approxTransit(w, lw, n), M, L);
  const Jrise = Jnoon - (Jset - Jnoon);
  return { sunrise: fromJulian(Jrise), sunset: fromJulian(Jset) };
}

export function isDaytime(now = new Date()) {
  const { sunrise, sunset } = sunTimes(now);
  return now >= sunrise && now < sunset;
}

/** 'auto' | 'light' | 'dark' 설정에 따라 지금 적용할 테마 */
export function currentTheme(now = new Date()) {
  const mode = store.settings().theme || 'auto';
  if (mode === 'light' || mode === 'dark') return mode;
  return isDaytime(now) ? 'light' : 'dark';
}

let applied = null;
export function applyTheme() {
  const theme = currentTheme();
  if (theme === applied) return;
  applied = theme;
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#f6f6fb' : '#0b0b1a');
  // 재생 중에는 상태바가 숨겨져 있으니 목록 화면 기준으로 맞춘다
  setStatusBarLight(theme === 'light');
}

export function startThemeClock() {
  applyTheme();
  setInterval(applyTheme, 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) applyTheme(); });
}

/** 설정 화면 안내용: "오늘 일출 07:32 · 일몰 17:14" */
export function todaySunText() {
  const { sunrise, sunset } = sunTimes(new Date());
  const f = (d) => d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
  return `오늘 일출 ${f(sunrise)} · 일몰 ${f(sunset)} (서울 기준)`;
}

/** 설정이 바뀌면 바로 다시 적용 */
export function refreshTheme() {
  applied = null;
  applyTheme();
}
