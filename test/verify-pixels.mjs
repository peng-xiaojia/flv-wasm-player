import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const b64 = readFileSync(new URL('../test/screenshot.png', import.meta.url)).toString('base64');

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto('about:blank');

const res = await page.evaluate(async (b64) => {
  const img = new Image();
  img.src = 'data:image/png;base64,' + b64;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  let nonBlack = 0, bright = 0, colored = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    if (r > 12 || g > 12 || b > 12) nonBlack++;
    if (r > 80 || g > 80 || b > 80) bright++;
    if (Math.max(r, g, b) - Math.min(r, g, b) > 30) colored++;
  }
  return { total: d.length / 4, nonBlack, bright, colored, size: [img.width, img.height] };
}, b64);

console.log('PIXEL STATS:', JSON.stringify(res));
await browser.close();

const ratio = res.nonBlack / res.total;
if (ratio < 0.5 || res.colored < res.total * 0.05) {
  console.error('❌ 截图基本是黑屏或无色');
  process.exit(1);
}
console.log('✅ 截图为真实彩色视频画面（非黑屏）');
