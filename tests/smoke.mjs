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

// 가짜 유튜브 데이터 (oEmbed)
const VIDEOS = {
  TJMR0000001: { title: '[TJ노래방] 좋은날 - 아이유 / TJ Karaoke', channel: 'TJ KARAOKE' },
  KYMR0000002: { title: '[KY 금영노래방] 아이유 - 밤편지 (KY.49744)', channel: 'KY Karaoke' },
  ORIG0000003: { title: 'IU(아이유) _ Good Day(좋은 날) MV', channel: '1theK (원더케이)' },
};

let failures = 0;
const check = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failures++; };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 412, height: 860 } });
page.on('pageerror', (e) => { console.log('PAGE ERROR', e.message); failures++; });
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) console.log('console.error', m.text()); });

let oembedCalls = 0;
await page.route('https://www.youtube.com/iframe_api', (r) => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(here, 'mock-youtube.js'), 'utf8') }));
await page.route(/youtube\.com\/oembed/, (r) => {
  oembedCalls++;
  const id = new URL(new URL(r.request().url()).searchParams.get('url')).searchParams.get('v');
  const v = VIDEOS[id];
  const cors = { 'access-control-allow-origin': '*' };
  if (!v) return r.fulfill({ status: 404, headers: cors, body: 'Not Found' });
  return r.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify({ title: v.title, author_name: v.channel }) });
});
await page.route(/googleapis\.com/, (r) => { check(false, 'Data API 호출 없어야 함'); r.abort(); });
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
  const nk = (x) => x.replace(/\s+/g, '');
  const hit = Object.keys(NUMS[brand]).find((k) => nk(k) === nk(kw));
  const list = m[1] === 'song' && hit ? NUMS[brand][hit] : [];
  return r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(list.map((x) => ({ brand, ...x }))) });
});
await page.addInitScript(() => { window.__mockDuration = 20; });

await page.goto(base + 'index.html');
check(await page.isVisible('text=아직 곡이 없습니다'), '빈 목록 안내');

// 설정: 반복 기본값, API 키 항목 없음
await page.click('#btn-settings');
check((await page.locator('.seg').nth(1).locator('[data-on]').innerText()) === '전체 반복', '기본 반복: 전체 반복');
check((await page.locator('input[type=password]').count()) === 0 && !(await page.isVisible('text=API 키')), '설정에 API 키 항목 없음');
await page.screenshot({ path: path.join(shotDir, '1-settings.png') });
await page.click('.modal-head .icon-btn');

// 곡 추가 1: TJ 노래방 링크 → 제목/가수 → 번호 자동
await page.click('#btn-add');
await page.fill('.editor input[type=url]', 'https://www.youtube.com/watch?v=TJMR0000001');
await page.locator('.editor input[type=url]').dispatchEvent('change');
await page.waitForFunction(() => document.querySelector('.editor .vtitle')?.textContent.includes('TJ'));
await page.waitForFunction(() => document.querySelector('.editor input[placeholder="TJ 번호"]').value !== '');
const t1 = await page.locator('.editor input[placeholder="제목"]').inputValue();
const a1 = await page.locator('.editor input[placeholder="가수"]').inputValue();
check(t1 === '좋은날' && a1 === '아이유', `제목/가수 분석 (${t1} / ${a1})`);
check((await page.locator('.editor .slot, .editor .cand, .orig-float').count()) === 0, '원곡/짝 영상 자리 없음');
await page.waitForTimeout(300);
check((await page.locator('.editor input[placeholder="TJ 번호"]').inputValue()) === '31341', 'TJ 번호 자동 (다른 가수 제외)');
check((await page.locator('.editor input[placeholder="금영 번호"]').inputValue()) === '46406', '금영 번호 자동');
await page.screenshot({ path: path.join(shotDir, '2-editor.png') });
await page.click('.modal-actions >> text=저장');
await page.waitForSelector('.song-row');

// 곡 추가 2: 공유로 금영 노래방 링크 → 제목 속 KY 번호
await page.evaluate(() => window.singOnShared('https://youtu.be/KYMR0000002?si=xx'));
await page.waitForFunction(() => document.querySelector('.editor .vtitle')?.textContent.includes('밤편지'));
await page.waitForTimeout(400);
check((await page.locator('.editor input[placeholder="제목"]').inputValue()) === '밤편지', 'KY 제목 분석');
check((await page.locator('.editor input[placeholder="금영 번호"]').inputValue()) === '49744', '금영 번호 (영상 제목에서)');
await page.click('.modal-actions >> text=저장');
await page.waitForTimeout(200);

// 곡 추가 3: 노래방 영상이 아니어도 경고 없이 그대로 추가 (영문 제목에서 번호)
await page.click('#btn-add');
await page.fill('.editor input[type=url]', 'https://youtu.be/ORIG0000003');
await page.locator('.editor input[type=url]').dispatchEvent('change');
await page.waitForFunction(() => document.querySelector('.editor .vtitle')?.textContent.includes('MV'));
await page.waitForTimeout(400);
check(!(await page.isVisible('text=노래방(반주) 영상이 아닌')), '노래방 영상 아니어도 경고 없음');
await page.click('.modal-actions >> text=저장');
await page.waitForTimeout(200);
check((await page.locator('.song-row').count()) === 3, '세 곡 등록');
const nums = await page.locator('.song-nums').allInnerTexts();
check(nums[0].includes('31341') && nums[0].includes('46406'), `좋은날 번호 ${nums[0].replace(/\n/g, ' ')}`);
check(nums[1].includes('48671') && nums[1].includes('49744'), `밤편지 번호 ${nums[1].replace(/\n/g, ' ')}`);
check(nums[2].includes('31341'), `영문 제목 곡 번호 ${nums[2].replace(/\n/g, ' ')}`);
await page.fill('#search', '4867');
await page.waitForTimeout(250);
check((await page.locator('.song-row').count()) === 1, '노래방 번호로 검색');
await page.fill('#search', '');
await page.waitForTimeout(250);

// 같은 영상 다시 공유 → 이미 등록 안내
await page.evaluate(() => { window.singOnShared('https://youtu.be/TJMR0000001'); });
await page.waitForTimeout(200);
check(await page.isVisible('text=이미 등록된 곡입니다'), '중복 공유 안내');
await page.click('.modal-head .icon-btn');

// 셋째 곡 삭제 (재생 테스트는 두 곡으로)
await page.locator('.song-row').nth(2).locator('.more').click();
await page.click('text=🗑 삭제');
await page.click('.modal-actions >> text=삭제');
await page.waitForTimeout(200);
check((await page.locator('.song-row').count()) === 2, '삭제');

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
const st = () => page.evaluate(() => window.__ytPlayers.filter((p) => p.timer && p.node.isConnected).map((p) => ({ id: p.videoId, t: p.getCurrentTime(), muted: p.muted, vol: p.vol, state: p.state })));
let s = await st();
check(s.length === 1 && s[0].id === 'TJMR0000001' && s[0].state === 1 && !s[0].muted && s[0].vol === 100, '영상 하나를 소리 켜고 그대로 재생');
check((await page.locator('.orig-float, .sync-panel').count()) === 0, '원곡 버튼/싱크 없음');
// 큰 음소거 버튼: 소리만 끄고 영상은 계속
check(await page.isVisible('.mute-float'), '음축소 버튼 항상 보임');
await page.click('.mute-float');
await page.waitForTimeout(300);
s = await st();
check(!s[0].muted && s[0].vol === 20 && s[0].state === 1, `음축소: 20%로, 계속 재생 (${s[0].vol})`);
check((await page.locator('.mute-float').innerText()).includes('원래대로'), '줄인 상태 표시');
await page.screenshot({ path: path.join(shotDir, '5-muted.png') });
await page.screenshot({ path: path.join(shotDir, '4-playing.png') });

// 조작 버튼
await page.locator('.stage').click({ position: { x: 300, y: 200 } });
await page.waitForSelector('.player.show-controls');
await page.screenshot({ path: path.join(shotDir, '6-controls.png') });
const before = (await st()).find((x) => x.id === 'TJMR0000001').t;
await page.click('.pc[title="10초 앞으로"]');
await page.waitForTimeout(200);
const after = (await st()).find((x) => x.id === 'TJMR0000001').t;
check(after - before > 9, `10초 앞으로 (${before.toFixed(1)} → ${after.toFixed(1)})`);
// 진행 막대 끌기: 끄는 동안은 이동하지 않고, 손을 떼면 그 위치로
const bar = await page.locator('.p-progress').boundingBox();
const y = bar.y + bar.height / 2;
await page.mouse.move(bar.x + bar.width * 0.2, y);
await page.mouse.down();
await page.mouse.move(bar.x + bar.width * 0.5, y, { steps: 5 });
await page.mouse.move(bar.x + bar.width * 0.75, y, { steps: 5 });
const mid = (await st())[0].t;
check(mid < 13 && (await page.locator('.p-time').innerText()).startsWith('0:15'), `끄는 중에는 미리보기만 (${mid.toFixed(1)}초, ${await page.locator('.p-time').innerText()})`);
await page.mouse.up();
await page.waitForTimeout(200);
const dragged = (await st())[0].t;
check(dragged > 14.5 && dragged < 16, `진행 막대 끌어서 이동 (${dragged.toFixed(1)}초)`);
await page.evaluate(`${P('TJMR0000001')}.seekTo(2)`);
check((await page.evaluate(() => window.__ytlog.some((l) => l[1] === 'unload' && l[2] === 'captions'))), '유튜브 자동 자막 끔');
// 두 번 톡톡: 오른쪽 → 앞으로, 세 번 → 더, 왼쪽 → 뒤로, 한 번 → 조작 버튼 토글
await page.evaluate(`${P('TJMR0000001')}.seekTo(2)`);
const stage = await page.locator('.stage').boundingBox();
const tapAt = async (fx, n) => { for (let i = 0; i < n; i++) { await page.mouse.click(stage.x + stage.width * fx, stage.y + stage.height * 0.8); await page.waitForTimeout(120); } };
let dt0 = (await st())[0].t;
await tapAt(0.9, 2);
let dt1 = (await st())[0].t;
check(dt1 - dt0 > 9 && dt1 - dt0 < 11.5, `오른쪽 두 번 톡 → 10초 앞으로 (${dt0.toFixed(1)} → ${dt1.toFixed(1)})`);
check((await page.locator('.seek-ind.right').innerText()).includes('10초'), '이동 표시');
await page.screenshot({ path: path.join(shotDir, '6c-doubletap.png') });
await page.waitForTimeout(600);
await tapAt(0.1, 2);
let dt2 = (await st())[0].t;
check(dt1 - dt2 > 9 && dt1 - dt2 < 11, `왼쪽 두 번 톡 → 10초 뒤로 (${dt1.toFixed(1)} → ${dt2.toFixed(1)})`);
await page.waitForTimeout(600);
const shown = await page.evaluate(() => document.querySelector('#player').classList.contains('show-controls'));
await tapAt(0.9, 1);
await page.waitForTimeout(450);
check(shown !== (await page.evaluate(() => document.querySelector('#player').classList.contains('show-controls'))), '한 번 톡 → 조작 버튼 토글');
const dt3 = (await st())[0].t;
check(Math.abs(dt3 - dt2) < 2, '한 번 톡은 이동 안 함');
if (!(await page.evaluate(() => document.querySelector('#player').classList.contains('show-controls')))) await tapAt(0.5, 1);
check((await page.evaluate(() => window.__ytlog.some((l) => l[1] === 'setOption' && l[2].startsWith('captions,track')))), '자막 트랙 끄기');
// 자막: 곡마다 켜기 (한국어 직접 올린 자막, 크게), 다시 열어도 기억
await page.evaluate(() => { window.__ytlog.length = 0; });
await page.click('text=💬 자막 켜기');
await page.waitForTimeout(300);
const ccLog = await page.evaluate(() => window.__ytlog.filter((l) => l[1] === 'setOption').map((l) => l[2]));
check(ccLog.includes('captions,track,{"languageCode":"ko"}') && ccLog.includes('captions,fontSize,3'), `자막 켜기: 한국어 자막 크게 (${ccLog.slice(-2)})`);
check(await page.evaluate(() => JSON.parse(localStorage.getItem('sing.state.v1')).songs[0].cc === true), '자막 켜기 곡에 기억');
check((await page.locator('.pc.sm.on').innerText()).includes('자막 끄기'), '자막 버튼 상태');
await page.click('text=💬 자막 끄기');
await page.waitForTimeout(200);
check(await page.evaluate(() => JSON.parse(localStorage.getItem('sing.state.v1')).songs[0].cc === false), '자막 끄기 기억');
// 확대
await page.click('text=🔍 확대');
check(await page.evaluate(() => document.querySelector('#player').classList.contains('zoomed')), '확대 버튼');
await page.screenshot({ path: path.join(shotDir, '6b-zoomed.png') });
await page.click('text=🔍 원래대로');
// 핀치 줌: 두 손가락 벌리기 → 확대, 배율 기억 / 오므리기 → 원래 크기
const pinch = (d0, d1) => page.evaluate(([d0, d1]) => {
  const stage = document.querySelector('.stage');
  const r = stage.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const ev = (type, id, x) => stage.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: cy, bubbles: true }));
  ev('pointerdown', 1, cx - d0 / 2); ev('pointerdown', 2, cx + d0 / 2);
  for (let i = 1; i <= 5; i++) { const d = d0 + (d1 - d0) * i / 5; ev('pointermove', 1, cx - d / 2); ev('pointermove', 2, cx + d / 2); }
  ev('pointerup', 1, cx - d1 / 2); ev('pointerup', 2, cx + d1 / 2);
}, [d0, d1]);
const ctlBefore = await page.evaluate(() => document.querySelector('#player').classList.contains('show-controls'));
await pinch(100, 200);
await page.waitForTimeout(400);
const zl = await page.evaluate(() => JSON.parse(localStorage.getItem('sing.state.v1')).settings.zoomLevel);
check(await page.evaluate(() => document.querySelector('#player').classList.contains('zoomed')) && Math.abs(zl - 2) < 0.05, `핀치로 확대, 배율 기억 (${zl}배)`);
check((await page.evaluate(() => document.querySelector('.video-wrap').style.transform)).includes('scale(2'), '확대 배율 적용');
check(ctlBefore === await page.evaluate(() => document.querySelector('#player').classList.contains('show-controls')), '핀치는 톡으로 처리 안 함');
await page.click('text=🔍 원래대로');
await page.click('text=🔍 확대');
check((await page.evaluate(() => document.querySelector('.video-wrap').style.transform)).includes('scale(2'), '🔍 버튼은 맞춘 배율로');
await pinch(200, 60);
await page.waitForTimeout(200);
check(!(await page.evaluate(() => document.querySelector('#player').classList.contains('zoomed'))), '오므리면 원래 크기');
check(!(await page.evaluate(() => document.querySelector('#player').classList.contains('zoomed'))), '확대 해제');
check((await page.locator('.p-repeat').innerText()).includes('전체 반복'), '반복 상태 표시');

// 곡 끝 → 전체 반복이므로 다음 곡
await page.evaluate(`${P('TJMR0000001')}.seekTo(19.5)`);
await page.waitForFunction(() => document.querySelector('.p-title').textContent.includes('밤편지'), null, { timeout: 5000 });
check(true, '곡이 끝나면 다음 곡 자동 재생');
await page.waitForTimeout(800);
check((await st())[0].vol === 20, '다음 곡에서도 줄인 음량 유지');
await page.click('.mute-float');
await page.waitForTimeout(200);
check((await st())[0].vol === 100, '다시 누르면 원래 음량');
// 마지막 곡 끝 → 처음으로
await page.waitForTimeout(1500);
await page.evaluate(`${P('KYMR0000002')}.seekTo(19.5)`);
await page.waitForFunction(() => document.querySelector('.p-title').textContent.includes('좋은날'), null, { timeout: 5000 });
check(true, '전체 반복: 마지막 곡 뒤 처음 곡');

// 닫기 → 한 곡 반복 설정
await page.evaluate(() => window.singHandleBack());
await page.waitForTimeout(300);
check(await page.isHidden('#player'), '뒤로가기로 재생 종료');
await page.setViewportSize({ width: 412, height: 860 });
await page.click('#btn-settings');
await page.click('.seg-btn >> text=한 곡 반복');
await page.click('.seg-btn >> text=줄인 음량으로 시작');
await page.locator('input.range').fill('10');
check((await page.locator('.range-val').innerText()) === '10%', '음축소 음량 슬라이더');
await page.click('.seg-btn >> text=확대해서 시작');
await page.click('.modal-head .icon-btn');
await page.locator('.song-row').nth(1).click();
await page.waitForTimeout(1500);
await page.evaluate(`${P('KYMR0000002')}.seekTo(19.5)`);
await page.waitForTimeout(1500);
const rep = (await st()).find((x) => x.id === 'KYMR0000002');
check(rep && rep.vol === 10 && !rep.muted && (await page.locator('.mute-float').innerText()).includes('원래대로'), `설정: 줄인 음량(10%)으로 시작 (${rep && rep.vol})`);
check(await page.evaluate(() => document.querySelector('#player').classList.contains('zoomed')), '설정: 확대해서 시작');
check((await page.locator('.p-title').innerText()).includes('밤편지') && rep && rep.t < 3, `한 곡 반복 (${rep && rep.t.toFixed(1)}초)`);
await page.evaluate(() => window.singHandleBack());

// 부른 횟수, 저장 유지
const counts = await page.evaluate(() => JSON.parse(localStorage.getItem('sing.state.v1')).songs.map((s) => s.playCount));
check(counts[0] >= 1 && counts[1] >= 3, `부른 횟수 기록 (${counts})`);
await page.reload();
await page.waitForSelector('.song-row');
check((await page.locator('.song-row').count()) === 2, '저장 유지');
// 예전 데이터(원곡·API 키 포함) 호환
await page.evaluate(() => {
  const st = JSON.parse(localStorage.getItem('sing.state.v1'));
  st.settings.ytApiKey = 'AIzaOLDKEY';
  st.songs[0].origId = 'ORIG0000003';
  st.songs[0].origOffset = 1.5;
  localStorage.setItem('sing.state.v1', JSON.stringify(st));
});
await page.reload();
await page.waitForSelector('.song-row');
check((await page.locator('.song-row').count()) === 2, '예전 데이터 그대로 열림');
const exported = await page.evaluate(async () => (await import('./js/store.js')).exportJson());
check(!exported.includes('AIzaOLDKEY') && !exported.includes('origId'), '예전 API 키·원곡 정보 정리');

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

console.log(`oEmbed 호출: ${oembedCalls}회`);
await browser.close();
server.close();
console.log(failures ? `\n${failures}개 실패` : '\n모두 통과');
process.exit(failures ? 1 : 0);
