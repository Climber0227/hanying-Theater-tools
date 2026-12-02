// 验证「同周同区取大者」合并规则：
//   1) 镜像库（huaxu 结算榜）有该周 → 逐区取大者，快照更小的分数不能把它冲掉
//   2) 镜像库没有这个号（未上榜）→ 用快照分，标 dbMiss（渲染成「未进前100」）
//   3) 镜像库覆盖不到的周（本周 599）→ 直接用快照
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

// 镜像库：598 周在榜（暗影深林 4,321,098 / 火焰轮回 2,900,000，总分 7,221,098）
const rankMock = {
    status: 'success',
    data: {
        weeks: [{
            week: 598, difficulty: 16, playerName: '原审纽币', total: 7221098, rank: 21,
            zones: [
                { id: 1, name: '暗影深林', mech: '合军聚众', monster: '群怪', score: 4321098, rank: { rank: 3, total: 20 }, chars: [{ id: 1, characterName: '比安卡', frameName: '晖暮', rank: 4, grade: 'SS' }] },
                { id: 2, name: '火焰轮回', mech: '困兽犹斗', monster: '单怪', score: 2900000, rank: { rank: 5, total: 20 }, chars: [{ id: 2, characterName: '露西亚', frameName: '深红囚影', rank: 5, grade: 'SSS' }] }
            ],
            start: '2026-11-22T21:00:00Z', finish: '2026-11-29T10:00:00Z'
        }],
        coverage: [
            { week: 598, finish: '2026-11-29T10:00:00Z' },
            { week: 597, finish: '2026-11-22T10:00:00Z' }
        ]
    }
};

// 服务端快照
//   598：暗影深林更小（必须被忽略）、火焰轮回更大（必须覆盖）
//   597：镜像库没这个号 → 用快照分，标未进前100
//   599：本周
//   590：仅快照有，locked
const snapshotMock = {
    status: 'success',
    data: {
        uid: ROLE_ID,
        weeks: [
            {
                uid: ROLE_ID, week: 598, difficulty: 16, total: 7400000,
                zones: [{ name: '暗影深林', score: 4100000, team: [], subZones: [], times: 3 },
                    { name: '火焰轮回', score: 3050000, team: [{ name: '露西亚', grade: 'SSS' }], subZones: [], times: 3 }],
                week_finish: '2026-11-29T10:00:00Z', locked: true, sample_count: 7, updated_at: '2026-11-29T10:30:00Z'
            },
            {
                uid: ROLE_ID, week: 597, difficulty: 16, total: 5000000,
                zones: [{ name: '暗影深林', score: 2000000, team: [{ name: '比安卡', grade: 'SS' }], subZones: [], times: 3 },
                    { name: '火焰轮回', score: 3000000, team: [], subZones: [], times: 3 }],
                week_finish: '2026-11-22T10:00:00Z', locked: true, sample_count: 6, updated_at: '2026-11-22T10:30:00Z'
            },
            {
                uid: ROLE_ID, week: 599, difficulty: 16, total: 12345678,
                zones: [{ name: '暗影深林', score: 7000000, team: [{ name: '比安卡', grade: 'SSS+' }], subZones: ['零落'], times: 3 },
                    { name: '火焰轮回', score: 5345678, team: [{ name: '露西亚', grade: 'SSS' }], subZones: [], times: 3 }],
                week_finish: '2026-12-06T10:00:00Z', locked: false, sample_count: 2, updated_at: '2026-12-03T10:30:00Z'
            },
            {
                uid: ROLE_ID, week: 590, difficulty: 16, total: 5555555,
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
const zoneOf = (w, name) => {
    const rec = byWeek[w];
    const z = rec && (rec.zones || []).find(x => x.name === name);
    return z ? { score: z.score, source: z.scoreSource || 'mirror', teamRank: z.teamRank, team: (z.team || []).map(t => t.name) } : null;
};

const out = {
    '598 暗影深林（快照更小→保留镜像库）': zoneOf('598', '暗影深林'),
    '598 火焰轮回（快照更大→覆盖）': zoneOf('598', '火焰轮回'),
    '598 总分（取大后求和）': byWeek['598'] && byWeek['598'].total,
    '598 是否被标未进前100': !!(byWeek['598'] && byWeek['598'].dbMiss),
    '597（镜像库未上榜→快照分）total': byWeek['597'] && byWeek['597'].total,
    '597 dbMiss': !!(byWeek['597'] && byWeek['597'].dbMiss),
    '597 来源': byWeek['597'] && byWeek['597'].source,
    '599（本周快照）total': byWeek['599'] && byWeek['599'].total,
    '590（仅快照旧周）total': byWeek['590'] && byWeek['590'].total,
    '590 locked': byWeek['590'] && byWeek['590'].locked,
    '周数': stored.length,
    errors
};
console.log(JSON.stringify(out, null, 2));

await page.screenshot({ path: 'docs/ui-audit/snapshot-merge.png', fullPage: false });
await browser.close();
