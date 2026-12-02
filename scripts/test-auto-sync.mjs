// 登录后自动同步 + 游戏 UID 渲染 的回归（生产域名，mock 云端与榜单接口）
import { chromium } from 'playwright';

const URL = process.argv[2] || 'https://jiatenghui.icu/#mine';
const ROLE_ID = '46126488';
const cloudStore = { role_id: ROLE_ID, role_server: '1000', role_name: '摸鱼の仔仔' };

const wzMock = {
    status: 'success',
    data: {
        warzone: {
            activity: 599, challenge: 16,
            area: {
                zones: [
                    { name: '暗影深林', description: '合军聚众：全员加成', buffs: [{ name: '零落' }] },
                    { name: '火焰轮回', description: '困兽犹斗：单怪上限', buffs: [{ name: '焚身' }] }
                ]
            }
        }
    }
};
const rankMock = {
    status: 'success',
    data: {
        weeks: [{ week: 598, difficulty: 16, playerName: '摸鱼の仔仔', total: 8123456, rank: 21, zones: [], start: '2026-11-22T21:00:00Z', finish: '2026-11-29T10:00:00Z' }],
        coverage: [
            { week: 598, finish: '2026-11-29T10:00:00Z' },
            { week: 597, finish: '2026-11-22T10:00:00Z' }
        ]
    }
};

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
let rankHits = 0;

await page.route('**/api/user-data**', async route => {
    const req = route.request();
    if (req.method() === 'GET') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: cloudStore }) });
    }
    try {
        const body = JSON.parse(req.postData() || '{}');
        if (body.key) cloudStore[body.key] = body.data;
    } catch { /* ignore */ }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"success"}' });
});
await page.route('**/servers/cn/warzone/current/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(wzMock) }));
await page.route('**/servers/cn/ppc/current/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: { ppc: { activity: 599, bosses: [] } } }) }));
await page.route(/\/api\/wz-ranks/, r => {
    rankHits++;
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rankMock) });
});

await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_auth_player_name', '测试账号');
    // 同账号 owner：否则 _adoptScores() 会把 role_* 当成「上一个号」清掉（换号隔离）
    localStorage.setItem('huaxu_scores_owner', '13800138000');
});
await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(7000);

const uidText = await page.locator('.ma-uid').first().textContent().catch(() => '');
const msgs = await page.locator('.msh-rebuild-msg').allTextContents().catch(() => []);
const btnCount = await page.locator('.msh-rebuild', { hasText: '同步历史排行榜' }).count();
const rows = await page.locator('.score-table tbody tr').count();
const sourceHits = page.__sourceHits || 0;
const histBtn = await page.locator('.score-history-action .msh-rebuild').count();
const headerBtn = await page.locator('.mine-section-header .msh-rebuild').count();

console.log(JSON.stringify({
    '游戏UID渲染': uidText,
    '自动同步调用次数': rankHits,
    '状态提示': msgs,
    '还有同步按钮': btnCount,
    '表格行数': rows,
    '源站个人历史请求数': sourceHits,
    '历史行补全按钮': histBtn,
    '标题行补全按钮': headerBtn,
    errors: errors.slice(0, 3)
}, null, 2));

await page.screenshot({ path: 'docs/ui-audit/auto-sync-uid.png', fullPage: false });
await browser.close();
