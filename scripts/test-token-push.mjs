// 验证：登录时整包推送会不会把库街区 token 一起推上云（定时任务要用它）
// 断言 PUT 的 key 列表里出现 kuro_token，且 wz_scores 仍然按 uid 分桶
import { chromium } from 'playwright';

const SITE = process.argv[2] || 'https://jiatenghui.icu';

const nas = {
    status: 'success'
};

const browser = await chromium.launch({ channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const puts = [];

await page.route('**/api/user-data**', async route => {
    const req = route.request();
    if (req.method() === 'PUT') {
        let body = {};
        try { body = JSON.parse(req.postData() || '{}'); } catch { body = {}; }
        puts.push(body.key);
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(nas) });
    }
    // GET：返回旧快照（只有 1 周），用来触发「本地更全 → 回传」
    return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
            status: 'success',
            data: { wz_scores: [{ week: 598, total: 1, timestamp: 1 }] }
        })
    });
});

await page.goto(`${SITE}/#mine`, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => {
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_role_id', '46126488');
    localStorage.setItem('kurobbs_token', 'KURO_TOKEN_FOR_TEST');
    localStorage.setItem('kurobbs_bound_user', '13800138000');
    localStorage.setItem('my_wz_scores', JSON.stringify([
        { week: 599, total: 8800000, roleId: '46126488', timestamp: Date.now(), zones: [{ name: 'A', score: 8800000 }] }
    ]));
});
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(9000);

const keys = [...new Set(puts)];
const result = {
    '全部云端写入': keys,
    '包含 kuro_token': keys.includes('kuro_token'),
    '包含 uid 分桶': keys.some(k => /^wz_scores:\d+$/.test(k)),
    'errors': []
};
page.on('pageerror', e => result.errors.push(String(e)));
console.log(JSON.stringify(result, null, 2));

await browser.close();
process.exit(result['包含 kuro_token'] ? 0 : 3);
