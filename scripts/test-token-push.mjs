// 直接调 auth._pushToCloud()，验证整包推送里的 key 清单（尤其 kuro_token）
import { chromium } from 'playwright';
const SITE = process.argv[2] || 'https://jiatenghui.icu';
const browser = await chromium.launch({ channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const puts = [];
const errors = [];
page.on('pageerror', e => errors.push(String(e)));

await page.route('**://api.kurobbs.com/**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ code: 200, msg: 'OK', data: { list: [] } })
}));

await page.route('**/api/user-data**', async route => {
    const req = route.request();
    if (req.method() === 'PUT') {
        let key = null;
        try { key = JSON.parse(req.postData() || '{}').key; } catch { key = '-'; }
        puts.push(key);
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"success"}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: {} }) });
});

await page.goto(`${SITE}/#mine`, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => {
    localStorage.setItem('huaxu_debug', '1');
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_scores_owner', '13800138000');
    localStorage.setItem('huaxu_role_id', '46126488');
    localStorage.setItem('huaxu_role_server', '1000');
    localStorage.setItem('kurobbs_token', 'KURO_TOKEN_FOR_TEST');
    localStorage.setItem('kurobbs_phone', '19530130925');
    localStorage.setItem('player_search_history', JSON.stringify(['摸鱼']));
});
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(4000);

const pushed = await page.evaluate(async () => {
    const a = window.__huaxuAuth;
    if (!a) return { error: 'auth 未挂到 window（huaxu_debug 没生效？）' };
    const before = localStorage.getItem('kurobbs_token');
    await a._pushToCloud();
    return { before, token: !!a.token, playerId: a.playerId };
});

await page.waitForTimeout(1500);
const keys = [...new Set(puts)];
console.log(JSON.stringify({
    '推送前 token': pushed.before,
    '整包推送的 key': keys,
    '包含 kuro_token': keys.includes('kuro_token'),
    '包含 kuro_phone(应排除)': keys.includes('kuro_phone'),
    'errors': errors
}, null, 2));
await browser.close();
process.exit(keys.includes('kuro_token') && !keys.includes('kuro_phone') ? 0 : 3);
