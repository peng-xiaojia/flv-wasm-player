// 端到端加载验证：无头 Chrome 里用 WASM(C/openH264) 解码器播放 test.flv
import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const SRC = process.env.SRC || '/test.flv';
const ENGINE = process.env.ENGINE || 'wasm';
const WASM = process.env.WASM || '/flv-h264-decoder.js';
const url = `${BASE}/?src=${SRC}&engine=${ENGINE}&wasm=${WASM}&autoplay=1`;
const EXPECT_ENGINE = process.env.EXPECT_ENGINE || (ENGINE === 'wasm' ? 'WASM' : 'WebCodecs');

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--no-sandbox'],
});

const page = await browser.newPage();
const logs = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

let stats = null;
const deadline = Date.now() + 20000;
while (Date.now() < deadline) {
  stats = await page.evaluate(() => {
    const p = window.__flvPlayer;
    return p ? p.getStats() : null;
  }).catch(() => null);
  if (stats && stats.renderedFrames >= 10) break;
  await page.waitForTimeout(250);
}

const badge = await page.evaluate(() => document.querySelector('.flv-badge')?.textContent ?? '').catch(() => '');
const errMsg = await page.evaluate(() => document.querySelector('.flv-err-msg')?.textContent ?? '').catch(() => '');

console.log('STATS:', JSON.stringify(stats, null, 2));
console.log('ERRMSG:', errMsg);
console.log('BADGE:', badge);
if (logs.length) console.log('CONSOLE:\n' + logs.slice(0, 20).join('\n'));

await browser.close();

const ok = stats
  && stats.state === 'playing'
  && stats.engine.includes(EXPECT_ENGINE)
  && stats.decodedFrames >= 10
  && stats.renderedFrames >= 10
  && badge.includes(EXPECT_ENGINE);

if (!ok) {
  console.error('❌ 验证失败');
  process.exit(1);
}
console.log(`✅ 验证通过：${stats.engine} 已加载，解码 ${stats.decodedFrames} 帧，渲染 ${stats.renderedFrames} 帧`);
