// 验证极验滑块兜底：三种网络情况各跑一次，看 UI 多久给出什么提示
// node scripts/test-geetest-fix.mjs <mode> <url>   mode: normal | api | static
import { chromium } from 'playwright';

const MODE = process.argv[2] || 'normal';
const URL = process.argv[3] || 'http://localhost:5173/';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const t0 = Date.now();
const log = (...a) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

page.on('pageerror', e => log('[pageerror]', e.message));

if (MODE === 'api') {
    // 挑战配置接口全挂：gt4.js 能下，但 init 永远不回调
    for (const host of ['gcaptcha4.geetest.com', 'gcaptcha4.geevisit.com', 'gcaptcha4.gsensebot.com']) {
        await page.route(`**://${host}/**`, r => r.abort('connectionreset'));
    }
}
if (MODE === 'static') {
    // 静态脚本全挂：连 initGeetest4 都拿不到
    for (const host of ['static.geetest.com', 'static.geevisit.com']) {
        await page.route(`**://${host}/**`, r => r.abort('blockedbyclient'));
    }
}

await page.goto(URL + '#mine', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(2500);
const btn = page.locator('button', { hasText: '手机号登录' }).first();
if (await btn.count()) { await btn.click(); await page.waitForTimeout(600); }
await page.locator('input[placeholder="手机号"]').first().fill('13800138000');

const tClick = Date.now();
await page.locator('button.login-modal-send').first().click();

let firstVisible = null;
let finalMsg = '';
for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(500);
    const s = await page.evaluate(() => {
        const wrap = document.querySelector('.geetest_wrap, .geetest_box, [class*="geetest"] canvas');
        let visible = false;
        if (wrap) {
            const r = wrap.getBoundingClientRect();
            const st = getComputedStyle(wrap);
            visible = r.width > 50 && r.height > 50 && st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0;
        }
        return { visible, msg: document.querySelector('.data-mgmt-msg')?.innerText || '' };
    });
    if (s.visible && firstVisible == null) firstVisible = Date.now();
    if (s.msg && s.msg !== '请完成滑块验证…') { finalMsg = s.msg; break; }
}
const dt = (Date.now() - tClick) / 1000;
log(`mode=${MODE} 滑块可见=${firstVisible ? `是(+${((firstVisible - tClick) / 1000).toFixed(1)}s)` : '否'} 最终提示="${finalMsg}" 用时=${dt.toFixed(1)}s`);
await page.screenshot({ path: `docs/ui-audit/geetest-fix-${MODE}.png` }).catch(() => {});
await browser.close();