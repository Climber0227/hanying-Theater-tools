// 验证：最新周（镜像库还没抓的 599）用服务端每日快照（wz_player_weeks）兜底
// 断言：599 行来自快照、locked=true；598/597/596 仍按榜单库规则；快照不越权覆盖镜像库的周
import { chromium } from 'playwright';

const URL = process.argv[2] || 'https://jiatenghui.icu/#mine';
const ROLE_ID = '46126488';

const wzMock = {
    status: 'success',
    data: {
        warzone: {
            activity: 599, challenge: 16,
            area: { zones: [{ name: '暗影深林', description: '合军聚众：全员加成', buffs: [{ name: '零落' }] }] }
        }
    }
};

const rankMock = {
    status: 'success',
    data: {
        weeks: [{
            week: 598, difficulty: 16, playerName: '摸鱼の仔仔', total: 8123456, rank: 21,
            zones: [{ id: 1, name: '暗影深林', mech: '合军聚众', monster: '群怪', score: 4321098, rank: { rank: 3, total: 20 }, chars: [{ id: 1, characterName: '比安卡', frameName: '晖暮', rank: 4, grade: 'SS' }] }],
            start: '2026-11-22T21:00:00Z', finish: '2026-11-29T10:00:00Z'
        }],
        coverage: [
            { week: 598, finish: '2026-11-29T10:00:00Z' },
            { week: 597, finish: '2026-11-22T10:00:00Z' }
        ]
    }
};

// 服务端快照：599 周（本周，未结算 → locked false）+ 590 周（旧周，locked true，但镜像库没覆盖到，应当补上）
const snapshotMock = {
    status: 'success',
    data: {
        uid: ROLE_ID,
        weeks: [
            {
                uid: ROLE_ID, week: 599, difficulty: 16, role_name: '原审纽币', total: 12345678,
                zones: [{ name: '暗影深林', score: 7000000, team: [{ name: '比安卡', grade: 'SSS+' }], subZones: ['零落'], times: 3 },
                    { name: '火焰轮回', score: 5345678, team: [{ name: '露西亚', grade: 'SSS' }], subZones: [], times: 3 }],
                week_finish: '2026-12-06T10:00:00Z', locked: false, sample_count: 2, updated_at: '2026-12-03T10:30:00Z'
            },
            {
                uid: ROLE_ID, week: 590, difficulty: 16, role_name: '原审纽币', total: 5555555,
                zones: [{ name: '猩红冰原', score: 5555555, team: [], subZones: [], times: 1 }],
                week_finish: '2026-10-04T10:00:00Z', locked: true, sample_count: 7, updated_at: '2026-10-04T10:30:00Z'
            }
        ]
    }
};

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));

await page.route('**/api/user-data**', route => {
    const req = route.request();
    if (req.method() === 'GET') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: { role_id: ROLE_ID, role_server: '1000', role_name: '原审纽币' } }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"success"}' });
});
await page.route('**/servers/cn/warzone/current/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(wzMock) }));
await page.route('**/servers/cn/ppc/current/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"success","data":{"ppc":{"activity":599,"bosses":[]}}}' }));
await page.route(/\/api\/wz-scores\?/, r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(snapshotMock) }));
await page.route(/\/api\/wz-ranks/, r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rankMock) }));

await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_role_id', '46126488');
});

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(7000);

const stored = await page.evaluate(() => {
    try { return JSON.parse(localStorage.getItem('my_wz_scores')) || []; } catch { return []; }
});
const byWeek = Object.fromEntries(stored.map(r => [String(r.week), r]));
const msg = await page.evaluate(() => {
    const el = document.querySelector('.msh-rebuild-msg');
    return el ? el.textContent.trim() : '';
});

console.log(JSON.stringify({
    '599（快照本周）total': byWeek['599'] && byWeek['599'].total,
    '599 来源': byWeek['599'] && byWeek['599'].source,
    '599 区数': byWeek['599'] && byWeek['599'].zones.length,
    '599 locked': byWeek['599'] && byWeek['599'].locked,
    '599 全榜名次（快照没有榜 → 0）': byWeek['599'] && byWeek['599'].totalRank,
    '598（镜像库）total': byWeek['598'] && byWeek['598'].total,
    '598 是否被快照覆盖': byWeek['598'] && byWeek['598'].source === 'kuro-snapshot',
    '590（仅快照有，旧周）total': byWeek['590'] && byWeek['590'].total,
    '590 locked': byWeek['590'] && byWeek['590'].locked,
    '状态文案': msg,
    '周数': stored.length,
    errors
}, null, 2));

await page.screenshot({ path: 'docs/ui-audit/snapshot-merge.png', fullPage: false });
await browser.close();
