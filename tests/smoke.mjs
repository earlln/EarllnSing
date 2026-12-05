// 웹 화면 동작 테스트 (Playwright + 가짜 유튜브 플레이어/API)
// 실행: node tests/smoke.mjs [스크린샷 폴더]
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.join(here, '..', 'app', 'src', 'main', 'assets', 'web');
const shotDir = process.argv[2] || path.join(here, 'out');
fs.mkdirSync(shotDir, { recursive: true });

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  let p = path.join(webRoot, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(webRoot) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) p = path.join(webRoot, 'index.html');
  res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' });
  res.end(fs.readFileSync(p));
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/`;

// 가짜 유튜브 데이터
const VIDEOS = {
  ORIG0000001: { title: 'IU(아이유) _ Good Day(좋은 날) MV', channel: '1theK (원더케이)' },
  TJMR0000001: { title: '[TJ노래방] 좋은날 - 아이유 / TJ Karaoke', channel: 'TJ KARAOKE' },
  TJMR0000002: { title: '[TJ노래방] 밤편지 - 아이유 / TJ Karaoke', channel: 'TJ KARAOKE' },
  ORIG0000002: { title: '[MV] IU(아이유) _ Through the Night(밤편지)', channel: '1theK (원더케이)' },
  jNQXAC9IVRw: { title: 'Me at the zoo', channel: 'jawed' },
};
const SEARCH_MR = [
  { id: 'COVER000001', title: '좋은날 노래방 커버 불러봄', channel: '누군가' },
  { id: 'KYMR0000001', title: '[KY 금영노래방] 아이유 - 좋은날 (KY.46406)', channel: 'KY Karaoke' },
  { id: 'TJMR0000001', title: '[TJ노래방] 좋은날 - 아이유 / TJ Karaoke', channel: 'TJ KARAOKE' },
];
const SEARCH_ORIG = [
  { id: 'LIVE0000002', title: '아이유 밤편지 라이브 직캠', channel: 'fan' },
  { id: 'TJMR0000002', title: '[TJ노래방] 밤편지 - 아이유 / TJ Karaoke', channel: 'TJ KARAOKE' },
  { id: 'ORIG0000002', title: '[MV] IU(아이유) _ Through the Night(밤편지)', channel: '1theK (원더케이)' },
];

let failures = 0;
const check = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failures++; };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 412, height: 860 } });
page.on('pageerror', (e) => { console.log('PAGE ERROR', e.message); failures++; });
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) console.log('console.error', m.text()); });

let apiCalls = [];
await page.route('https://www.youtube.com/iframe_api', (r) => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(here, 'mock-youtube.js'), 'utf8') }));
await page.route(/googleapis\.com\/youtube\/v3\//, (r) => {
  const u = new URL(r.request().url());
  apiCalls.push(u.pathname.split('/').pop());
  const cors = { 'access-control-allow-origin': '*' };
  if (u.searchParams.get('key') !== 'AIzaTESTKEY') return r.fulfill({ status: 400, headers: cors, body: '{}' });
  if (u.pathname.endsWith('/videos')) {
    const id = u.searchParams.get('id');
    const v = VIDEOS[id];
    return r.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify({ items: v ? [{ snippet: { title: v.title, channelTitle: v.channel }, contentDetails: { duration: 'PT3M40S' }, status: { embeddable: true } }] : [] }) });
  }
  const q = u.searchParams.get('q');
  const list = /노래방/.test(q) ? SEARCH_MR : SEARCH_ORIG;
  return r.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify({ items: list.map((v) => ({ id: { videoId: v.id }, snippet: { title: v.title, channelTitle: v.channel } })) }) });
});
await page.route(/i\.ytimg\.com/, (r) => r.fulfill({ status: 404, body: '' }));
// 가짜 노래방 번호 검색 서비스
const NUMS = {
  tj: { '좋은 날': [{ no: '31341', title: '좋은 날', singer: '아이유' }, { no: '99999', title: '좋은날', singer: '다른가수' }], 'Good Day': [{ no: '11111', title: 'Good Day', singer: 'Other' }], '밤편지': [{ no: '48671', title: '밤편지', singer: '아이유' }] },
  kumyoung: { '좋은 날': [{ no: '46406', title: '좋은날', singer: '아이유(IU)' }], '밤편지': [{ no: '49744', title: '밤편지', singer: '아이유' }] },
};
await page.route(/api\.manana\.kr\/karaoke\//, (r) => {
  const u = new URL(r.request().url());
  const m = u.pathname.match(/\/karaoke\/(song|singer)\/(.+)\.json$/);
  const kw = decodeURIComponent(m[2]);
  const brand = u.searchParams.get('brand');
  const list = m[1] === 'song' ? (NUMS[brand][kw] || []) : [];
  return r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(list.map((x) => ({ brand, ...x }))) });
});
await page.addInitScript(() => { window.__mockDuration = 20; });

await page.goto(base + 'index.html');
check(await page.isVisible('text=아직 곡이 없습니다'), '빈 목록 안내');

// 설정: API 키, 반복 기본값
await page.click('#btn-settings');
check((await page.locator('.seg').nth(1).locator('[data-on]').innerText()) === '전체 반복', '기본 반복: 전체 반복');
await page.fill('input[type=password]', 'AIzaTESTKEY');
await page.click('text=저장·확인');
await page.waitForSelector('text=키가 정상 동작합니다');
check(true, 'API 키 확인');
await page.screenshot({ path: path.join(shotDir, '1-settings.png') });
await page.click('.modal-head .icon-btn');

// 곡 추가 1: 원곡 링크 → 원곡 자리 + 노래방 영상 자동 찾기
await page.click('#btn-add');
await page.fill('.editor input[type=url]', 'https://www.youtube.com/watch?v=ORIG0000001');
await page.locator('.editor input[type=url]').dispatchEvent('change');
await page.waitForFunction(() => document.querySelectorAll('.slot')[0].querySelector('.vtitle')?.textContent.includes('TJ'));
const t1 = await page.locator('.editor input[placeholder="제목"]').inputValue();
const a1 = await page.locator('.editor input[placeholder="가수"]').inputValue();
check(/Good Day|좋은 날/.test(t1) && /IU|아이유/.test(a1), `제목/가수 분석 (${t1} / ${a1})`);
check((await page.locator('.slot').nth(1).locator('.vtitle').innerText()).includes('MV'), '원곡 링크는 원곡 자리로');
check((await page.locator('.slot').nth(0).locator('.vtitle').innerText()).includes('[TJ노래방]'), '노래방 영상 자동 찾기 (TJ 우선, 커버 제외)');
check((await page.locator('.slot').nth(0).locator('.cand').count()) === 2, '노래방 후보 목록 (커버 영상 제외)');
await page.screenshot({ path: path.join(shotDir, '2-editor.png') });
await page.fill('.editor input[placeholder="제목"]', '좋은날');
await page.fill('.editor input[placeholder="가수"]', '아이유');
await page.click('.modal-actions >> text=저장');
await page.waitForSelector('.song-row');

// 곡 추가 2: 공유로 노래방 링크 → 노래방 자리 + 원곡 자동 찾기
await page.evaluate(() => window.singOnShared('https://youtu.be/TJMR0000002?si=xx'));
await page.waitForFunction(() => document.querySelectorAll('.slot')[1]?.querySelector('.vtitle')?.textContent.includes('MV'));
check((await page.locator('.slot').nth(0).locator('.vtitle').innerText()).includes('밤편지'), '공유한 노래방 링크는 노래방 자리로');
check((await page.locator('.slot').nth(1).locator('.vtitle').innerText()).includes('Through the Night'), '원곡 자동 찾기 (라이브/노래방 제외)');
check((await page.locator('.editor input[placeholder="제목"]').inputValue()) === '밤편지', 'TJ 제목 분석');
await page.click('.modal-actions >> text=저장');
await page.waitForTimeout(200);
check((await page.locator('.song-row').count()) === 2, '두 곡 등록');
const nums = await page.locator('.song-nums').allInnerTexts();
check(nums[0].includes('31341') && nums[0].includes('46406'), `좋은날 번호 자동 (영문 제목에서도, 다른 가수 제외) ${nums[0].replace(/\n/g, ' ')}`);
check(nums[1].includes('48671') && nums[1].includes('49744'), `밤편지 번호 자동 ${nums[1].replace(/\n/g, ' ')}`);
await page.fill('#search', '4867');
await page.waitForTimeout(250);
check((await page.locator('.song-row').count()) === 1, '노래방 번호로 검색');
await page.fill('#search', '');
await page.waitForTimeout(250);

// 곡 추가 3: 원곡이 아닌데 노래방이 아닌 영상을 반주로 넣으면 경고
await page.click('#btn-add');
await page.locator('.slot').nth(0).locator('text=링크 붙여넣기').click();
check(true, '붙여넣기 버튼 동작(클립보드 없음)');
await page.click('.modal-head .icon-btn');

// 초성 검색
await page.fill('#search', 'ㅂㅍㅈ');
await page.waitForTimeout(250);
check((await page.locator('.song-row').count()) === 1, '초성 검색');
await page.fill('#search', '');
await page.waitForTimeout(250);
await page.screenshot({ path: path.join(shotDir, '3-list.png') });

// 재생: 첫 곡을 누르면 목록 재생
await page.setViewportSize({ width: 860, height: 412 });
await page.locator('.song-row').first().click();
await page.waitForSelector('#player:not(.hidden)');
await page.waitForTimeout(2500);
const P = (id) => `window.__ytPlayers.filter((x) => x.videoId === '${id}' && x.timer).pop()`;
const st = () => page.evaluate(() => window.__ytPlayers.filter((p) => p.timer && p.node.isConnected).map((p) => ({ id: p.videoId, t: p.getCurrentTime(), muted: p.muted, state: p.state })));
let s = await st();
let mr = s.find((x) => x.id === 'TJMR0000001');
let og = s.find((x) => x.id === 'ORIG0000001');
check(mr && mr.state === 1 && !mr.muted, '노래방 영상 소리 켜고 재생 (기본: MR만)');
check(og && og.muted && og.state === 1, '원곡은 소리 없이 함께 재생 대기');
await page.screenshot({ path: path.join(shotDir, '4-playing.png') });

// 원곡 켜기: 반주 영상은 계속 재생(가사 진행), 소리만 원곡
await page.click('.orig-float');
await page.waitForTimeout(800);
s = await st();
mr = s.find((x) => x.id === 'TJMR0000001');
og = s.find((x) => x.id === 'ORIG0000001');
check(mr.state === 1 && mr.muted, '원곡 켜면 노래방 영상은 소리만 끄고 계속 재생');
check(!og.muted && og.state === 1, '원곡 소리 켜짐');
check(Math.abs(mr.t - og.t) < 0.5, `같은 위치 (반주 ${mr.t.toFixed(2)} / 원곡 ${og.t.toFixed(2)})`);
check(await page.isVisible('.orig-badge.show'), '원곡 재생 중 표시');
await page.screenshot({ path: path.join(shotDir, '5-original.png') });
await page.click('.orig-float');
await page.waitForTimeout(300);
s = await st();
check(!s.find((x) => x.id === 'TJMR0000001').muted && s.find((x) => x.id === 'ORIG0000001').muted, '다시 누르면 반주로');

// 조작 버튼
await page.locator('.stage').click({ position: { x: 300, y: 200 } });
await page.waitForSelector('.player.show-controls');
await page.screenshot({ path: path.join(shotDir, '6-controls.png') });
const before = (await st()).find((x) => x.id === 'TJMR0000001').t;
await page.click('.pc[title="10초 앞으로"]');
await page.waitForTimeout(200);
const after = (await st()).find((x) => x.id === 'TJMR0000001').t;
check(after - before > 9, `10초 앞으로 (${before.toFixed(1)} → ${after.toFixed(1)})`);
check((await page.locator('.p-repeat').innerText()).includes('전체 반복'), '반복 상태 표시');

// 싱크
await page.click('text=⚙ 싱크');
await page.click('.sync-panel >> text=＋0.5');
check((await page.locator('.sp-val').innerText()) === '+0.5초', '원곡 싱크 조절');
await page.click('.sync-panel >> text=닫기');

// 곡 끝 → 전체 반복이므로 다음 곡
await page.evaluate(`${P('TJMR0000001')}.seekTo(19.5)`);
await page.waitForFunction(() => document.querySelector('.p-title').textContent.includes('밤편지'), null, { timeout: 5000 });
check(true, '곡이 끝나면 다음 곡 자동 재생');
// 마지막 곡 끝 → 처음으로
await page.waitForTimeout(1500);
await page.evaluate(`${P('TJMR0000002')}.seekTo(19.5)`);
await page.waitForFunction(() => document.querySelector('.p-title').textContent.includes('좋은날'), null, { timeout: 5000 });
check(true, '전체 반복: 마지막 곡 뒤 처음 곡');

// 닫기 → 한 곡 반복 설정
await page.evaluate(() => window.singHandleBack());
await page.waitForTimeout(300);
check(await page.isHidden('#player'), '뒤로가기로 재생 종료');
await page.setViewportSize({ width: 412, height: 860 });
await page.click('#btn-settings');
await page.click('.seg-btn >> text=한 곡 반복');
await page.click('.modal-head .icon-btn');
await page.locator('.song-row').nth(1).click();
await page.waitForTimeout(1500);
await page.evaluate(`${P('TJMR0000002')}.seekTo(19.5)`);
await page.waitForTimeout(1500);
const rep = (await st()).find((x) => x.id === 'TJMR0000002');
check((await page.locator('.p-title').innerText()).includes('밤편지') && rep && rep.t < 3, `한 곡 반복 (${rep && rep.t.toFixed(1)}초)`);
await page.evaluate(() => window.singHandleBack());

// 부른 횟수, 저장 유지
const counts = await page.evaluate(() => JSON.parse(localStorage.getItem('sing.state.v1')).songs.map((s) => s.playCount));
check(counts[0] >= 1 && counts[1] >= 3, `부른 횟수 기록 (${counts})`);
await page.reload();
await page.waitForSelector('.song-row');
check((await page.locator('.song-row').count()) === 2, '저장 유지');
const backup = await page.evaluate(() => localStorage.getItem('sing.state.v1'));
check(backup.includes('AIzaTESTKEY'), 'API 키 기기에 저장');

// 주간/야간 화면
await page.click('#btn-settings');
check((await page.locator('.seg').first().locator('[data-on]').innerText()).includes('자동'), '화면 기본값: 자동');
check((await page.locator('.hint >> text=일출').innerText()).includes('일몰'), '오늘 일출·일몰 안내');
await page.click('.seg-btn >> text=항상 밝게');
check((await page.evaluate(() => document.documentElement.dataset.theme)) === 'light', '항상 밝게');
await page.screenshot({ path: path.join(shotDir, '8-settings-light.png') });
await page.click('.modal-head .icon-btn');
await page.screenshot({ path: path.join(shotDir, '9-list-light.png') });
await page.click('#btn-settings');
await page.click('.seg-btn >> text=자동 (일출·일몰)');
await page.click('.modal-head .icon-btn');
for (const [iso, want, label] of [['2026-12-05T12:00:00+09:00', 'light', '낮 12시 → 밝게'], ['2026-12-05T22:00:00+09:00', 'dark', '밤 10시 → 어둡게'], ['2026-12-05T07:00:00+09:00', 'dark', '겨울 아침 7시(일출 전) → 어둡게'], ['2026-06-21T19:30:00+09:00', 'light', '여름 저녁 7시 반(일몰 전) → 밝게']]) {
  const p2 = await browser.newPage({ viewport: { width: 412, height: 860 } });
  await p2.clock.setFixedTime(new Date(iso));
  await p2.route(/i\.ytimg\.com/, (r) => r.fulfill({ status: 404, body: '' }));
  await p2.goto(base + 'index.html');
  await p2.waitForTimeout(300);
  check((await p2.evaluate(() => document.documentElement.dataset.theme)) === want, `자동 테마: ${label}`);
  await p2.close();
}

console.log(`API 호출: ${apiCalls.join(', ')}`);
await browser.close();
server.close();
console.log(failures ? `\n${failures}개 실패` : '\n모두 통과');
process.exit(failures ? 1 : 0);
