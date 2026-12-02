// 验证：榜单库 × 站点记录 合并后的最终数据，确实按 uid 落到云端（wz_scores:46126488）
// 断言：PUT 的 key 带 uid；payload 同时包含「库里在榜的周」与「库里未上榜、用自己记录兜底」的周
import { chromium } from 'playwright';

const URL = process.argv[2] || 'https://jiatenghui.icu/#mine';
const ROLE_ID = '46126488';
const cloudStore = { role_id: ROLE_ID, role_server: '1000', role_name: '摸鱼の仔仔' };
const puts = [];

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

// 库里：598 周在榜；597 周该玩家没进前100（应该用自己记录兜底）；596 周两边都没有（未上榜）
const rankMock = {
    status: 'success',
    data: {
        weeks: [{
            week: 598, difficulty: 16, playerName: '摸鱼の仔仔', total: 8123456, rank: 21,
            zones: [{
                id: 1, name: '暗影深林', mech: '合军聚众', monster: '群怪', score: 4321098, rank: { rank: 3, total: 20 },
                chars: [{ id: 1, characterName: '比安卡', frameName: '晖暮', rank: 4, grade: 'SS' }]
            }],
            start: '2026-11-22T21:00:00Z', finish: '2026-11-29T10:00:00Z'
        }],
        coverage: [
            { week: 598, finish: '2026-11-29T10:00:00Z' },
            { week: 597, finish: '2026-11-22T10:00:00Z' },
            { week: 596, finish: '2026-11-15T10:00:00Z' }
        ]
    }
};

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));

await page.route('**/api/user-data**', async route => {
    const req = route.request();
    if (req.method() === 'GET') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: cloudStore }) });
    }
    try {
        const body = JSON.parse(req.postData() || '{}');
        if (body.key) {
            puts.push({ key: body.key, weeks: Array.isArray(body.data) ? body.data.map(r => r.week) : null, hasRoleId: Array.isArray(body.data) ? body.data.map(r => r && r.roleId) : null });
            cloudStore[body.key] = body.data;
        }
    } catch { /* ignore */ }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"success"}' });
});
await page.route('**/servers/cn/warzone/current/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(wzMock) }));
await page.route('**/servers/cn/ppc/current/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: { ppc: { activity: 599, bosses: [] } } }) }));
await page.route(/\/api\/wz-ranks/, r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rankMock) }));

await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_role_id', '46126488');
    // 站点自己保存的 597 周记录（榜外，分数 + 阵容），用来验证「库未上榜 → 自己记录兜底」
    localStorage.setItem('my_wz_scores', JSON.stringify([{
        week: '597', diff: '16', groupName: '传奇小队', groupLevel: '80 - 120',
        zones: [{ id: 1, name: '暗影深林', mech: '合军聚众', monster: '群怪', score: 3900000, team: [{ id: 1, name: '比安卡', grade: 'SS' }] }],
        total: 3900000, totalRank: 0, timestamp: Date.parse('2026-11-22T10:00:00Z'), roleId: '46126488'
    }]));
});

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(6000);

const ls = await page.evaluate(() => ({ roleId: localStorage.getItem('huaxu_role_id'), owner: localStorage.getItem('huaxu_scores_owner'), split: localStorage.getItem('huaxu_scores_uid_split') }));
console.log('LS', JSON.stringify(ls));
const stored = await page.evaluate(() => {
    try { return JSON.parse(localStorage.getItem('my_wz_scores')) || []; } catch { return []; }
});
const byWeek = Object.fromEntries(stored.map(r => [String(r.week), r]));
const uidPuts = puts.filter(p => /^wz_scores:\d+$/.test(p.key));

const out = {
    '全部云端写入': puts.map(p => p.key),
    '带 uid 的云端写入次数': uidPuts.length,
    '云端键': Array.from(new Set(uidPuts.map(p => p.key))),
    '最后一次写入包含周': uidPuts.length ? uidPuts[uidPuts.length - 1].weeks : null,
    '598（库在榜）total': byWeek['598'] && byWeek['598'].total,
    '598 全榜名次': byWeek['598'] && byWeek['598'].totalRank,
    '597（库未上榜→自己记录兜底）total': byWeek['597'] && byWeek['597'].total,
    '597 是否被抹成未上榜': !!(byWeek['597'] && byWeek['597'].missing),
    '596（两边都没有）未上榜': !!(byWeek['596'] && byWeek['596'].missing),
    errors
};
console.log(JSON.stringify(out, null, 2));

await page.screenshot({ path: 'docs/ui-audit/persist-merged.png', fullPage: false });
await browser.close();
