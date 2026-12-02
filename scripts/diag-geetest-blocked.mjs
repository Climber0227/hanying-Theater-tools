// 诊断 2：模拟「极验请求被拦」的几种情况，看 UI 有没有反馈
// node scripts/diag-geetest-blocked.mjs <mode>   mode: challenge | script | all
import { chromium } from 'playwright';

const MODE = process.argv[2] || 'challenge';
const URL = process.argv[3] || 'https://jiatenghui.icu/';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const t0 = Date.now();
const log = (...a) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

page.on('pageerror', e => log('[pageerror]', e.message));
page.on('requestfailed', r => { if (/geetest/i.test(r.url())) log('[reqfail]', r.url().slice(0, 90), r.failure()?.errorText); });

if (MODE === 'challenge' || MODE === 'all') {
    await page.route('**://gcaptcha4.geetest.com/**', r => r.abort('connectionreset'));
}
if (MODE === 'script' || MODE === 'all') {
    await page.route('**://static.geetest.com/**', r => r.abort('blockedbyclient'));
    await page.route('**://static.geevisit.com/**', r => r.abort('blockedbyclient'));
}

await page.goto(URL + '#mine', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const btn = page.locator('button', { hasText: '手机号登录' }).first();
if (await btn.count()) { await btn.click(); await page.waitForTimeout(800); }
await page.locator('input[placeholder="手机号"]').first().fill('13800138000');
await page.locator('button.login-modal-send').first().click();

for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(2000);
    const s = await page.evaluate(() => ({
        msg: document.querySelector('.data-mgmt-msg')?.innerText || '',
        gt: typeof window.initGeetest4,
        box: [...document.querySelectorAll('[class*="geetest"]')].length,
        errText: (document.body.innerText.match(/验证[^\n]{0,20}(失败|出错|重试)[^\n]{0,10}/g) || []).join('|')
    }));
    log('state', JSON.stringify(s));
}
await page.screenshot({ path: `docs/ui-audit/geetest-blocked-${MODE}.png` }).catch(() => {});
await browser.close();