import { chromium } from 'playwright';
const SITE = process.argv[2] || 'https://jiatenghui.icu';
const browser = await chromium.launch({ channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const log = [];
page.on('request', r => {
    if (r.url().includes('/api/user-data')) log.push([r.method(), (() => { try { return JSON.parse(r.postData() || '{}').key; } catch { return '-'; } })()]);
});
page.on('console', m => { if (/auth|push|token/i.test(m.text())) log.push(['console', m.text().slice(0, 120)]); });

await page.route('**/api/user-data**', async route => {
    const req = route.request();
    if (req.method() === 'PUT') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"success"}' });
    return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ status: 'success', data: { wz_scores: [{ week: 598, total: 1, timestamp: 1 }] } })
    });
});

await page.goto(`${SITE}/#mine`, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => {
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_scores_owner', '13800138000');
    localStorage.setItem('huaxu_role_id', '46126488');
    localStorage.setItem('kurobbs_token', 'KURO_TOKEN_FOR_TEST');
    localStorage.setItem('my_wz_scores', JSON.stringify([
        { week: 599, total: 8800000, roleId: '46126488', timestamp: Date.now(), zones: [{ name: 'A', score: 8800000 }] }
    ]));
});
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(10000);
const ls = await page.evaluate(() => ({
    token: localStorage.getItem('kurobbs_token'),
    scores: JSON.parse(localStorage.getItem('my_wz_scores') || '[]').length,
    owner: localStorage.getItem('huaxu_scores_owner')
}));
console.log(JSON.stringify({ ls, requests: log }, null, 2));
await browser.close();
