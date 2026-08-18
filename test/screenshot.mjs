import { chromium } from 'playwright-core';

const url = 'http://127.0.0.1:5173/?src=/test.flv&engine=wasm&wasm=/flv-h264-decoder.js&autoplay=1';
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--no-sandbox'] });
const page = await browser.newPage();
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

const deadline = Date.now() + 15000;
let stats = null;
while (Date.now() < deadline) {
  stats = await page.evaluate(() => window.__flvPlayer?.getStats() ?? null).catch(() => null);
  if (stats && stats.renderedFrames >= 5) break;
  await page.waitForTimeout(200);
}
await page.waitForTimeout(200);
await page.locator('.flv-video-wrap').screenshot({ path: new URL('../test/screenshot.png', import.meta.url).pathname });
console.log('stats:', JSON.stringify(stats));
await browser.close();
console.log('SCREENSHOT_SAVED');
