// 诊断 5：手机视口 + 触摸，看滑块是否出现在可视区、是否被弹窗挡住
// node scripts/diag-geetest-mobile.mjs [url]
import { chromium, devices } from 'playwright';

const URL = process.argv[2] || 'http://127.0.0.1:5173/';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ ...devices['iPhone 13'] });
const page = await ctx.newPage();
const log = (...a) => console.log(...a);
page.on('pageerror', e => log('[pageerror]', e.message));

await page.goto(URL + '#mine', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);

const loginBtn = page.locator('button', { hasText: '手机号登录' }).first();
await loginBtn.waitFor({ timeout: 20000 });
await loginBtn.click();
const phone = page.locator('input[placeholder="手机号"]').first();
await phone.waitFor({ timeout: 10000 });
await phone.fill('13800138000');
log('弹窗已打开');

await page.locator('button.login-modal-send').first().click();
await page.waitForTimeout(6000);

const info = await page.evaluate(() => {
    const wrap = document.querySelector('.geetest_wrap');
    const ghost = document.querySelector('.geetest_popup_ghost');
    const r = wrap?.getBoundingClientRect();
    const g = ghost?.getBoundingClientRect();
    return {
        vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio,
        wrap: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null,
        ghost: g ? { w: Math.round(g.width), h: Math.round(g.height), z: getComputedStyle(ghost).zIndex } : null,
        msg: document.querySelector('.data-mgmt-msg')?.innerText || '',
        gtNodes: document.querySelectorAll('[class*="geetest"]').length
    };
});
log('手机视口:', JSON.stringify(info));
await page.screenshot({ path: 'docs/ui-audit/geetest-mobile.png' }).catch(() => {});
await browser.close();