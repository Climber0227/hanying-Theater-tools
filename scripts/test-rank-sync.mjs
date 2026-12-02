// 「我的」→「同步历史排行榜」交互验证（榜单接口用 mock，不依赖库是否已建表）
// 用法：node scripts/test-rank-sync.mjs [url]
import { chromium } from 'playwright';

const URL = process.argv[2] || 'https://jiatenghui.icu/#mine';
const ROLE_ID = '27826672';

function coverageRange(from, to) {
    const out = [];
    for (let w = from; w <= to; w++) {
        out.push({
            week: w,
            difficulties: [13, 14, 16],
            start: new Date(Date.UTC(2025, 0, 1) + (w - 488) * 7 * 864e5).toISOString(),
            finish: new Date(Date.UTC(2025, 0, 1) + ((w - 488) * 7 + 6) * 864e5).toISOString()
        });
    }
    return out;
}

const mock = {
    status: 'success',
    data: {
        playerId: ROLE_ID,
        weeks: [
            {
                week: 598, difficulty: 16, name: '摸鱼の仔仔', total: 40211876, rank: 12,
                zones: [
                    {
                        id: 5, name: '暗影深林', mech: '合军聚众', monster: '群怪', score: 15200432,
                        rank: { rank: 3, total: 25 },
                        chars: [
                            { id: 1071004, characterName: '卡列尼娜', frameName: '辉晓', rank: 6, grade: 'SSS+' },
                            { id: 1041005, characterName: '比安卡', frameName: '晖暮', rank: 5, grade: 'SSS' },
                            { id: 1331003, characterName: '莉莉丝', frameName: '谬影', rank: 5, grade: 'SSS' }
                        ]
                    },
                    {
                        id: 8, name: '火焰轮回', mech: '困兽犹斗', monster: '单怪', score: 12500444,
                        rank: { rank: 7, total: 31 },
                        chars: [
                            { id: 1131004, characterName: '薇拉', frameName: '灼惘', rank: 5, grade: 'SSS' },
                            { id: 1021006, characterName: '露西亚', frameName: '誓焰', rank: 5, grade: 'SSS' },
                            { id: 1081004, characterName: '渡边', frameName: '尘铭', rank: 5, grade: 'SSS' }
                        ]
                    },
                    {
                        id: 9, name: '熵钟异数', mech: '祸不单行', monster: '双怪', score: 12511000,
                        rank: { rank: 5, total: 22 },
                        chars: [
                            { id: 1111001, characterName: '罗塞塔', frameName: '凛冽', rank: 4, grade: 'SS' },
                            { id: 1031001, characterName: '里', frameName: '乱数', rank: 6, grade: 'SSS+' },
                            { id: 1051001, characterName: '七实', frameName: '风暴', rank: 5, grade: 'SSS' }
                        ]
                    }
                ]
            },
            {
                week: 549, difficulty: 14, name: '摸鱼の仔仔', total: 10016422, rank: 48,
                zones: [
                    {
                        id: 5, name: '暗影深林', mech: '合军聚众', monster: '群怪', score: 5658995,
                        rank: { rank: 1, total: 17 },
                        chars: [
                            { id: 1071004, characterName: '卡列尼娜', frameName: '辉晓', rank: 5, grade: 'SSS' },
                            { id: 1041005, characterName: '比安卡', frameName: '晖暮', rank: 5, grade: 'SSS' },
                            { id: 1331003, characterName: '莉莉丝', frameName: '谬影', rank: 5, grade: 'SSS' }
                        ]
                    },
                    {
                        id: 8, name: '火焰轮回', mech: '困兽犹斗', monster: '单怪', score: 4357427,
                        rank: { rank: 1, total: 1 },
                        chars: [
                            { id: 1131004, characterName: '薇拉', frameName: '灼惘', rank: 4, grade: 'SS' },
                            { id: 1021006, characterName: '露西亚', frameName: '誓焰', rank: 4, grade: 'SS' },
                            { id: 1081004, characterName: '渡边', frameName: '尘铭', rank: 4, grade: 'SS' }
                        ]
                    }
                ]
            }
        ],
        coverage: coverageRange(488, 598)
    }
};

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

let hit = 0;
await page.route('**/api/wz-ranks?**', route => {
    hit++;
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mock) });
});

// 本周区名/周号：不 mock 的话代理 502+直连抖动会让战区表格停在骨架屏
const wzMock = { status: 'success', data: { warzone: { activity: 599, challenge: 16, area: { zones: [
    { name: '暗影深林', description: '合军聚众：全员加成', buffs: [{ name: '零落' }] },
    { name: '火焰轮回', description: '困兽犹斗：单怪上限', buffs: [{ name: '焚身' }] },
    { name: '熵钟异数', description: '祸不单行：双怪', buffs: [{ name: '逆流' }] }
] } } } };
await page.route('**/servers/cn/warzone/current/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(wzMock) }));
await page.route('**/servers/cn/ppc/current/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: { ppc: { activity: 599, bosses: [{ name: 'Boss1' }] } } }) }));

// 云端接口假成功：否则 401 会把 token 清掉，页面直接变成只读态
await page.route('**/api/user-data**', route => {
    const m = route.request().method();
    if (m === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: {} }) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"success"}' });
});

await page.addInitScript(roleId => {
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_auth_player_name', '测试账号');
    localStorage.setItem('my_wz_last_sync', JSON.stringify({ roleId, serverId: '1000', at: Date.now() }));
    localStorage.setItem('my_wz_scores', JSON.stringify([{
        week: '599', diff: '16', groupName: '传奇小队', groupLevel: '80 - 120',
        zones: [{ name: '暗影深林', score: 15000000, team: [], times: 0 }],
        total: 15000000, totalRank: 0, totalDiff: 0, timestamp: Date.now(),
        source: 'kuro-sync', roleId
    }]));
}, ROLE_ID);

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.msh-rebuild', { timeout: 20000 });

const btn = page.locator('.msh-rebuild', { hasText: '同步历史排行榜' }).first();
await btn.click();
await page.waitForTimeout(4000);
console.log('DEBUG hits=', hit,
    'msg=', await page.locator('.msh-rebuild-msg').first().textContent().catch(() => '<none>'),
    'allRebuild=', await page.locator('.msh-rebuild').allTextContents().catch(() => []),
    'errors=', JSON.stringify(errors.slice(0, 4)),
    'bodyText=', (await page.locator('body').innerText()).slice(0, 500).replace(/\n+/g, ' | '));
await page.screenshot({ path: 'docs/ui-audit/rank-sync-debug.png', fullPage: false });

const msg = await page.locator('.msh-rebuild-msg').first().textContent();
const rows = await page.locator('.score-table tbody tr').count();
const badges = await page.locator('.score-src.rank').count();
const missingCells = await page.locator('.score-cell-empty').count();
const has549 = await page.locator('.score-table tbody tr', { hasText: '第549周' }).count();
const rankCell = await page.locator('.score-table tbody tr', { hasText: '第549周' }).locator('.score-cell-rank').first().textContent().catch(() => '');

const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('my_wz_scores') || '[]'));
const stored549 = stored.find(s => String(s.week) === '549');
const stored598 = stored.find(s => String(s.week) === '598');
const storedMissing = stored.filter(s => s.missing).length;

console.log(JSON.stringify({
    url: URL,
    apiHits: hit,
    msg,
    rows,
    badges,
    missingCells,
    has549,
    rankCell,
    storedWeeks: stored.length,
    stored549: stored549 && { diff: stored549.diff, total: stored549.total, rank: stored549.totalRank, zoneRanks: (stored549.zones || []).map(z => z.teamRank), team: (stored549.zones || [])[0] && (stored549.zones[0].team || []).map(t => `${t.name}${t.grade}`) },
    stored598: stored598 && { total: stored598.total, rank: stored598.totalRank },
    storedMissing,
    errors: errors.slice(0, 5)
}, null, 2));

await page.screenshot({ path: 'docs/ui-audit/rank-sync-test.png', fullPage: false });
await browser.close();
