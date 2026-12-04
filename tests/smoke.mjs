// 웹 화면 동작 테스트 (Playwright + 가짜 유튜브 API)
// 실행: node tests/smoke.mjs [스크린샷 폴더]
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.join(here, '..', 'app', 'src', 'main', 'assets', 'web');
const shotDir = process.argv[2] || path.join(here, 'out');
fs.mkdirSync(shotDir, { recursive: true });

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const p = path.join(webRoot, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(webRoot) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) {
    const idx = path.join(webRoot, 'index.html');
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(fs.readFileSync(idx));
  }
  res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' });
  res.end(fs.readFileSync(p));
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/`;

const LRC = [
  '[00:03.00]첫 번째 줄 가사입니다',
  '[00:06.00]두 번째 줄 노래해요',
  '[00:09.00]',
  '[00:20.00]간주 뒤 세 번째 줄',
  '[00:23.00]마지막 줄입니다',
].join('\n');

let failures = 0;
const check = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failures++; };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 412, height: 860 } });
page.on('pageerror', (e) => { console.log('PAGE ERROR', e.message); failures++; });
page.on('console', (m) => { if (m.type() === 'error') console.log('console.error', m.text()); });

await page.route('https://www.youtube.com/iframe_api', (r) => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(here, 'mock-youtube.js'), 'utf8') }));
await page.route(/youtube\.com\/oembed/, (r) => r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ title: '[TJ노래방] 좋은날 - 아이유 / TJ Karaoke', author_name: 'TJ KARAOKE' }) }));
await page.route(/lrclib\.net\/api\/search/, (r) => r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify([
  { trackName: '좋은날', artistName: '아이유', albumName: 'Real', duration: 230, plainLyrics: 'x', syncedLyrics: null },
  { trackName: '좋은날', artistName: '아이유', albumName: 'Real', duration: 230, plainLyrics: 'a', syncedLyrics: LRC },
]) }));
await page.route(/i\.ytimg\.com/, (r) => r.fulfill({ status: 404, body: '' }));
await page.addInitScript(() => { window.__mockDuration = 30; });

await page.goto(base + 'index.html');
check(await page.isVisible('text=아직 곡이 없습니다'), '빈 목록 안내');

// 곡 추가
await page.click('#btn-add');
const mr = page.locator('.editor input[type=url]').first();
await mr.fill('https://www.youtube.com/watch?v=AAAAAAAAAAA&list=xyz');
await mr.dispatchEvent('change');
await page.waitForTimeout(300);
const title = await page.locator('.editor input[placeholder="제목"]').inputValue();
const artist = await page.locator('.editor input[placeholder="가수"]').inputValue();
check(title === '좋은날' && artist === '아이유', `영상 제목 자동 분석 (${title} / ${artist})`);
await page.locator('.editor input[type=url]').nth(1).fill('https://youtu.be/BBBBBBBBBBB');
await page.click('text=가사 자동 찾기');
await page.waitForSelector('.lyr-result');
check((await page.locator('.lyr-result').first().innerText()).includes('싱크 가사'), '싱크 가사가 먼저 표시');
await page.locator('.lyr-result').first().click();
check((await page.locator('.lyrics-input').inputValue()).includes('[00:03.00]'), '가사 선택 반영');
await page.screenshot({ path: path.join(shotDir, '1-editor.png') });
await page.click('.modal-actions >> text=저장');
await page.waitForSelector('.song-row');
check((await page.locator('.song-no').first().innerText()) === '1001', '1001번 부여');

// 두 번째 곡 (원곡/가사 없음)
await page.click('#btn-add');
await page.locator('.editor input[type=url]').first().fill('https://youtu.be/CCCCCCCCCCC');
await page.locator('.editor input[placeholder="제목"]').fill('테스트곡');
await page.locator('.editor input[placeholder="가수"]').fill('홍길동');
await page.click('.modal-actions >> text=저장');
await page.waitForTimeout(200);
check((await page.locator('.song-row').count()) === 2, '두 곡 등록');

// 초성 검색
await page.fill('#search', 'ㅈㅇㄴ');
await page.waitForTimeout(250);
check((await page.locator('.song-row').count()) === 1, '초성 검색');
await page.fill('#search', '');
await page.waitForTimeout(250);

// 가수별
await page.click('.tab[data-tab=artist]');
check((await page.locator('.artist-row').count()) === 2, '가수별 목록');
await page.click('.artist-row >> text=아이유');
check((await page.locator('.song-row').count()) === 1, '가수 페이지');
await page.click('.tab[data-tab=all]');
await page.screenshot({ path: path.join(shotDir, '2-list.png') });

// 키패드로 예약 + 우선예약
await page.click('#btn-keypad');
for (const d of '1002') await page.click(`.kp-grid >> text="${d}"`);
await page.click('.modal-actions >> text=예약');
for (const d of '1001') await page.click(`.kp-grid >> text="${d}"`);
check((await page.locator('.kp-match').innerText()).includes('좋은날'), '키패드 곡 이름 표시');
await page.screenshot({ path: path.join(shotDir, '3-keypad.png') });
await page.click('.modal-actions >> text=우선예약');
await page.click('.modal-head .icon-btn');
check((await page.locator('#queue-count').innerText()) === '2', '예약 2곡');
await page.click('#btn-queue');
check((await page.locator('.q-row').first().innerText()).includes('좋은날'), '우선예약이 맨 앞');
await page.click('.modal-actions >> text=시작');

// 재생 화면
await page.waitForSelector('#player:not(.hidden)');
await page.waitForTimeout(3800);
const lineText = await page.locator('.l-a .l-base').innerText();
check(lineText === '첫 번째 줄 가사입니다', `가사 표시 (${lineText})`);
const clip = await page.locator('.l-a .l-fill').evaluate((n) => n.style.clipPath);
check(/inset\(-20% (\d+\.?\d*)%/.test(clip) && Number(clip.match(/inset\(-20% (\d+\.?\d*)%/)[1]) < 100, `가사 색 진행 (${clip})`);
check((await page.locator('.l-b .l-base').innerText()) === '두 번째 줄 노래해요', '다음 줄 미리 표시');
check((await page.locator('.p-next').innerText()).includes('테스트곡'), '다음 곡 표시');
await page.screenshot({ path: path.join(shotDir, '4-playing.png') });

// 원곡 켜기
await page.click('.orig-float');
await page.waitForTimeout(800);
const log = await page.evaluate(() => window.__ytlog);
check(log.some(([v, m]) => v === 'BBBBBBBBBBB' && m === 'unmute'), '원곡 소리 켜짐');
check(log.some(([v, m]) => v === 'BBBBBBBBBBB' && m === 'play'), '원곡 함께 재생');
const times = await page.evaluate(() => window.__ytPlayers.filter((p) => p.state !== -1 && p.timer).map((p) => [p.videoId, p.getCurrentTime()]));
const mrT = times.find((t) => t[0] === 'AAAAAAAAAAA');
const orT = times.find((t) => t[0] === 'BBBBBBBBBBB');
check(mrT && orT && Math.abs(mrT[1] - orT[1]) < 0.5, `원곡 위치 동기화 (반주 ${mrT && mrT[1].toFixed(2)} / 원곡 ${orT && orT[1].toFixed(2)})`);
check(await page.isVisible('.orig-badge.show'), '원곡 재생 중 표시');
await page.screenshot({ path: path.join(shotDir, '5-original.png') });
await page.click('.orig-float');

// 간주 점프: 10초 지점(간주 중)으로 이동 후 점프 → 16초 근처
await page.evaluate(() => { const p = window.__ytPlayers.find((x) => x.videoId === 'AAAAAAAAAAA' && x.timer); p.seekTo(10); });
await page.waitForTimeout(600);
check(await page.isVisible('.interlude.show'), '간주 중 표시');
await page.screenshot({ path: path.join(shotDir, '6-interlude.png') });
await page.click('text=⏭ 간주점프');
await page.waitForTimeout(300);
const afterJump = await page.evaluate(() => window.__ytPlayers.find((x) => x.videoId === 'AAAAAAAAAAA' && x.timer).getCurrentTime());
check(afterJump > 15.5 && afterJump < 17.5, `간주 점프 (${afterJump.toFixed(2)}초)`);

// 템포
await page.click('.rc-group:has-text("템포") >> text=＋');
check((await page.locator('.rc-group:has-text("템포") .rc-val').innerText()) === '1.05', '템포 증가');

// 싱크 패널
await page.click('text=⚙ 싱크');
await page.click('.sync-panel .sp-row:has-text("가사") >> text=＋0.5');
check((await page.locator('.sync-panel .rc-val').first().innerText()) === '+0.5초', '가사 싱크 조절');
await page.screenshot({ path: path.join(shotDir, '7-sync.png') });
await page.click('.sync-panel >> text=닫기');

// 곡 끝 → 점수 → 다음 곡 자동 시작
await page.evaluate(() => { const p = window.__ytPlayers.find((x) => x.videoId === 'AAAAAAAAAAA' && x.timer); p.seekTo(29.5); });
await page.waitForSelector('.score-overlay:not(.hidden)', { timeout: 5000 });
await page.waitForTimeout(2000);
await page.screenshot({ path: path.join(shotDir, '8-score.png') });
await page.waitForSelector('.score-overlay.hidden', { state: 'attached', timeout: 8000 });
await page.waitForTimeout(500);
check((await page.locator('.p-title').innerText()).includes('테스트곡'), '다음 예약곡 자동 시작');
check(await page.evaluate(() => document.querySelector('#player').classList.contains('no-lyrics')), '가사 없는 곡은 가사 영역 숨김');

// 취소 → 목록으로
await page.evaluate(() => window.singHandleBack());
await page.waitForTimeout(300);
check(await page.isHidden('#player'), '뒤로가기로 재생 종료');
const recentCount = await page.evaluate(() => JSON.parse(localStorage.getItem('sing.state.v1')).songs.find((s) => s.no === 1001).playCount);
check(recentCount === 1, '부른 횟수 기록');

// 새로고침 후 데이터 유지
await page.reload();
await page.waitForSelector('.song-row');
check((await page.locator('.song-row').count()) === 2, '저장 유지');

// 공유 링크 처리
await page.evaluate(() => window.singOnShared('이 노래 들어봐 https://youtu.be/DDDDDDDDDDD?si=abc'));
await page.waitForSelector('.editor');
check((await page.locator('.editor input[type=url]').first().inputValue()).includes('DDDDDDDDDDD'), '공유 링크로 곡 추가 화면');

await browser.close();
server.close();
console.log(failures ? `\n${failures}개 실패` : '\n모두 통과');
process.exit(failures ? 1 : 0);
