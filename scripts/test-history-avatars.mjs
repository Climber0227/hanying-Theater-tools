// 验证：历史记录里渲染阵容头像（用 id → charIcons 索引解析），并确认图片真的加载出来
import { chromium } from 'playwright';

const URL = process.argv[2] || 'https://jiatenghui.icu/#mine';
const ROLE_ID = '46126488';
const cloudStore = {
    role_id: ROLE_ID,
    role_server: '1000',
    role_name: '摸鱼の仔仔',
    wz_scores: [{
        week: '549', diff: '14', groupName: '领袖小队', groupLevel: '55 - 79',
        zones: [
            {
                id: 1, name: '暗影深林', mech: '合军聚众', monster: '群怪', score: 5658995,
                teamRank: { rank: 1, total: 17 },
                team: [
                    { id: 1011002, name: '露西亚', frameName: '黎明', grade: 'SS' },
                    { id: 1021001, name: '露西亚', frameName: '红莲', grade: 'SSS' },
                    { id: 1021002, name: '露西亚', frameName: '鸦羽', grade: 'S' }
                ]
            },
            {
                id: 2, name: '火焰轮回', mech: '困兽犹斗', monster: '单怪', score: 4357427,
                teamRank: { rank: 1, total: 1 },
                team: [{ id: 1011003, name: '丽芙', frameName: '流光', grade: 'B' }, { id: 99999999, name: '测试', frameName: '未知', grade: 'SSS' }]
            }
        ],
        total: 10016422, totalRank: 48, timestamp: Date.parse('2025-12-21T10:00:00Z'), roleId: ROLE_ID
    }]
};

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

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));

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
await page.route(/\/api\/wz-ranks/, r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: { weeks: [], coverage: [] } }) }));

await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_role_id', '46126488');
    localStorage.setItem('huaxu_scores_uid_split', '46126488');
});

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(6000);

const avatars = await page.$$eval('.score-cell-team .sct-avatar', els => els.map(e => ({
    src: e.getAttribute('src'),
    alt: e.getAttribute('alt'),
    loaded: e.naturalWidth > 0,
    w: e.clientWidth
})));
const chips = await page.$$eval('.score-cell-team .sct-chip', els => els.map(e => e.textContent));
const rows = await page.$$eval('.score-table tbody tr', els => els.length);

const out = {
    '历史行数': rows,
    '头像数量': avatars.length,
    '头像全部加载': avatars.every(a => a.loaded),
    '头像明细': avatars,
    '字母兜底': chips,
    errors
};
console.log(JSON.stringify(out, null, 2));

await page.screenshot({ path: 'docs/ui-audit/history-avatars.png', fullPage: false });
await browser.close();
