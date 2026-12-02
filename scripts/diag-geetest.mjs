// 诊断：登录弹窗里的极验滑块为什么弹不出来
// 用法: node scripts/diag-geetest.mjs [url]   默认 https://jiatenghui.icu/
import { chromium } from 'playwright';

const URL = process.argv[2] || 'https://jiatenghui.icu/';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();

const log = (...a) => console.log(...a);
page.on('console', m => log('[console]', m.type(), m.text().slice(0, 300)));
page.on('pageerror', e => log('[pageerror]', e.message));
page.on('requestfailed', r => log('[reqfail]', r.url().slice(0, 120), r.failure()?.errorText));
page.on('response', r => {
    const u = r.url();
    if (/geetest|geevisit/i.test(u)) log('[geetest-resp]', r.status(), u.slice(0, 140));
});

log('open', URL + '#mine');
await page.goto(URL + '#mine', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(4000);

// 进入「我的」页（hash 路由）
if (!(await page.locator('text=手机号登录').count())) {
    const nav = page.locator('a,button').filter({ hasText: /^我的$/ });
    if (await nav.count()) { await nav.first().click(); await page.waitForTimeout(1500); }
}

const loginBtn = page.locator('button', { hasText: '手机号登录' }).first();
log('手机号登录按钮:', await loginBtn.count());
if (await loginBtn.count()) { await loginBtn.click(); await page.waitForTimeout(1200); }

const phoneInput = page.locator('input[placeholder="手机号"]').first();
log('手机号输入框:', await phoneInput.count());
if (await phoneInput.count()) {
    await phoneInput.fill('13800138000');
    const send = page.locator('button.login-modal-send').first();
    log('发送验证码按钮:', await send.count());
    // 点击前检查 gt4.js 是否已加载
    log('点击前 initGeetest4 =', await page.evaluate(() => typeof window.initGeetest4));
    await send.click();
    await page.waitForTimeout(6000);
}

const state = await page.evaluate(() => {
    const bodyText = document.body.innerText;
    const msg = document.querySelector('.data-mgmt-msg')?.innerText || '';
    const nodes = [...document.querySelectorAll('div,iframe')]
        .filter(el => /geetest|gee_|gt_|captcha/i.test(el.className || ''))
        .map(el => ({ cls: String(el.className).slice(0, 80), z: getComputedStyle(el).zIndex, vis: getComputedStyle(el).display + '/' + getComputedStyle(el).visibility, box: el.getBoundingClientRect().toJSON() }))
        .slice(0, 12);
    const scripts = [...document.querySelectorAll('script[src]')].map(s => s.src).filter(s => /geetest|geevisit/i.test(s));
    return {
        initGeetest4: typeof window.initGeetest4,
        msg,
        hasSliderText: /拖动|滑块|请完成下方验证|向右滑动/.test(bodyText),
        nodes, scripts,
        bodyTail: bodyText.slice(-300)
    };
});
log(JSON.stringify(state, null, 2));

await page.screenshot({ path: 'docs/ui-audit/geetest-diag.png', fullPage: false }).catch(e => log('shot fail', e.message));
await browser.close();