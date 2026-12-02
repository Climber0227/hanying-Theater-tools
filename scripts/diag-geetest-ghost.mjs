// 诊断 4：关闭滑块 → 看是否残留全屏 ghost 遮罩；再点一次是否还能弹
// node scripts/diag-geetest-ghost.mjs [url]
import { chromium } from 'playwright';

const URL = process.argv[2] || 'http://127.0.0.1:5173/';
const t0 = Date.now();
const log = (...a) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
page.on('pageerror', e => log('[pageerror]', e.message));

await page.goto(URL + '#mine', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);

const loginBtn = page.locator('button', { hasText: '手机号登录' }).first();
await loginBtn.waitFor({ timeout: 20000 });
await loginBtn.click();
const phone = page.locator('input[placeholder="手机号"]').first();
await phone.waitFor({ timeout: 10000 });
await phone.fill('13800138000');
log('弹窗已打开');

const send = page.locator('button.login-modal-send').first();
await send.click();
await page.waitForSelector('.geetest_wrap', { timeout: 15000 });
await page.waitForTimeout(1500);
log('滑块已出现');

const snap = sel => page.evaluate(s => {
    const els = [...document.querySelectorAll(s)];
    return els.map(el => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return { cls: el.className, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), disp: cs.display, vis: cs.visibility, pe: cs.pointerEvents, z: cs.zIndex };
    });
}, sel);

log('出现时 ghost:', JSON.stringify(await snap('.geetest_popup_ghost')));

// 关闭验证
const closeBtn = page.locator('text=关闭验证').first();
if (await closeBtn.count()) {
    await closeBtn.click({ force: true });
    await page.waitForTimeout(1200);
    log('关闭后 ghost:', JSON.stringify(await snap('.geetest_popup_ghost')));
    log('关闭后 wrap:', JSON.stringify(await snap('.geetest_wrap')));
} else {
    log('!! 没找到「关闭验证」');
}

// 关闭后尝试点击「登录」按钮，看是否被 ghost 拦截
const loginSubmit = page.locator('button', { hasText: /^登录$/ }).first();
log('登录按钮:', await loginSubmit.count());
try {
    await loginSubmit.click({ timeout: 4000 });
    log('登录按钮可点击 ✓');
} catch (e) {
    log('登录按钮不可点击 ✗', e.message.split('\n').slice(0, 3).join(' | '));
}

// 再点一次发送验证码
try {
    await send.click({ timeout: 4000 });
    await page.waitForTimeout(4000);
    const boxes = await page.evaluate(() => [...document.querySelectorAll('.geetest_wrap')].map(el => {
        const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y), disp: getComputedStyle(el).display };
    }));
    log('第二次点击后 boxes:', JSON.stringify(boxes));
} catch (e) {
    log('第二次点击失败 ✗', e.message.split('\n').slice(0, 3).join(' | '));
}

await page.screenshot({ path: 'docs/ui-audit/geetest-ghost.png' }).catch(() => {});
await browser.close();