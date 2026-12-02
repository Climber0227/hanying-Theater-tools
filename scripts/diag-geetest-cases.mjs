// 诊断 3：关闭滑块后再次点击，看第二次还能不能弹；以及手机视口下的表现
// node scripts/diag-geetest-cases.mjs [url]
import { chromium } from 'playwright';

const URL = process.argv[2] || 'http://127.0.0.1:5173/';
const t0 = Date.now();
const log = (...a) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function openLogin(page) {
    await page.goto(URL + '#mine', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    const btn = page.locator('button', { hasText: '手机号登录' }).first();
    if (await btn.count()) { await btn.click(); await page.waitForTimeout(800); }
    const p = page.locator('input[placeholder="手机号"]').first();
    if (await p.count()) await p.fill('13800138000');
    else log('!! 没找到手机号输入框');
}

// ---- case 1: 关闭后重开 ----
{
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await openLogin(page);
    const send = page.locator('button.login-modal-send').first();
    await send.click();
    await page.waitForTimeout(5000);
    let n = await page.evaluate(() => [...document.querySelectorAll('[class*="geetest"]')].length);
    log('case1 第一次 geetest 节点数:', n);
    const boxVisible = await page.evaluate(() => {
        const el = document.querySelector('.geetest_wrap');
        if (!el) return 'no .geetest_wrap';
        const r = el.getBoundingClientRect();
        return { w: r.width, h: r.height, x: r.x, y: r.y, display: getComputedStyle(el).display };
    });
    log('case1 第一次 box:', JSON.stringify(boxVisible));

    // 关闭验证（按钮文案「关闭验证」）
    const close = page.locator('text=关闭验证').first();
    log('关闭按钮:', await close.count());
    if (await close.count()) { await close.click({ force: true }); await page.waitForTimeout(1000); }

    await send.click(); // 第二次
    await page.waitForTimeout(5000);
    n = await page.evaluate(() => [...document.querySelectorAll('[class*="geetest"]')].length);
    log('case1 第二次 geetest 节点数:', n);
    const box2 = await page.evaluate(() => {
        const els = [...document.querySelectorAll('.geetest_wrap')];
        return els.map(el => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y), disp: getComputedStyle(el).display, vis: getComputedStyle(el).visibility }; });
    });
    log('case1 第二次 boxes:', JSON.stringify(box2));
    await page.screenshot({ path: 'docs/ui-audit/geetest-reopen.png' }).catch(() => {});
    await ctx.close();
}

// ---- case 2: 手机视口 ----
{
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await openLogin(page);
    await page.locator('button.login-modal-send').first().click();
    await page.waitForTimeout(6000);
    const info = await page.evaluate(() => {
        const el = document.querySelector('.geetest_wrap');
        if (!el) return { found: false, html: [...document.querySelectorAll('[class*="geetest"]')].length };
        const r = el.getBoundingClientRect();
        return { found: true, w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y), vw: innerWidth, vh: innerHeight };
    });
    log('case2 手机视口:', JSON.stringify(info));
    await page.screenshot({ path: 'docs/ui-audit/geetest-mobile.png' }).catch(() => {});
    await ctx.close();
}

await browser.close();