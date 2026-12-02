// 优先级回归：本周用库街区同步进来的真实分数，不能被「同步历史排行榜」的未上榜占位覆盖
// 场景：本周(599)我有分数但没进前100 → 镜像库 coverage 有 599、weeks 里没有我
// 用法：node scripts/test-priority-guard.mjs [url]
import { chromium } from 'playwright';

const URL = process.argv[2] || 'http://localhost:5173/#mine';
const ROLE_ID = '46126488';
const OTHER_ROLE = '27826672';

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
        // 库里只有 549 周有这个人；599 周他这周没进前 100
        weeks: [{
            week: 549, difficulty: 14, name: '测试号', total: 10016422, rank: 48,
            zones: [{
                id: 5, name: '暗影深林', mech: '合军聚众', monster: '群怪', score: 5658995,
                rank: { rank: 1, total: 17 },
                chars: [{ id: 1041005, characterName: '比安卡', frameName: '晖暮', rank: 5, grade: 'SSS' }]
            }]
        }],
        coverage: coverageRange(488, 599)
    }
};

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

await page.route('**/api/wz-ranks?**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mock) })
);

await page.addInitScript(arg => {
    const { roleId, otherRole } = arg;
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_auth_player_name', '测试账号');
    localStorage.setItem('my_wz_last_sync', JSON.stringify({ roleId, serverId: '1000', at: Date.now() }));
    localStorage.setItem('huaxu_role_id', String(roleId));
    localStorage.setItem('my_wz_scores', JSON.stringify([
        // 本周：库街区同步进来的真实分数（没进前100），带本号 roleId
        {
            week: '599', diff: '16', groupName: '传奇小队', groupLevel: '80 - 120',
            zones: [{ name: '暗影深林', score: 8800000, team: [{ name: '比安卡', grade: 'SSS' }], times: 2 }],
            total: 8800000, totalRank: 0, totalDiff: 0, timestamp: Date.now(),
            challengeTimes: 2, roleId
        },
        // 上一周：另一个号留下的记录（旧 bug 的残留），本号同名周应压掉它
        {
            week: '598', diff: '14', groupName: '英雄小队', groupLevel: '65 - 75',
            zones: [{ name: '火焰轮回', score: 12000000, team: [], times: 0 }],
            total: 12000000, totalRank: 0, totalDiff: 0, timestamp: Date.now() - 864e5,
            roleId: otherRole
        }
    ]));
}, { roleId: ROLE_ID, otherRole: OTHER_ROLE });

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.msh-rebuild', { timeout: 20000 });

// 按钮已改为登录后自动核对：等自动同步跑完（本地无 my_wz_rank_sync_at，必触发一次）
await page.waitForTimeout(7000);

const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('my_wz_scores') || '[]'));
const pick = w => stored.find(s => String(s.week) === String(w));
const w599 = pick(599);
const w598 = pick(598);
console.log(JSON.stringify({
    msg: await page.locator('.msh-rebuild-msg').first().textContent().catch(() => ''),
    // 断言 1：本周真实分数保留（分数、阵容、非占位）
    w599: w599 && { total: w599.total, missing: !!w599.missing, zones: (w599.zones || []).length, team: (w599.zones || [])[0] && (w599.zones[0].team || []).map(t => t.name) },
    // 断言 2：上一周属于另一个号的记录，被本号的「未上榜」占位取代
    w598: w598 && { roleId: w598.roleId, missing: !!w598.missing, total: w598.total },
    missingCount: stored.filter(s => s.missing).length,
    errors: errors.slice(0, 4)
}, null, 2));

await page.screenshot({ path: 'docs/ui-audit/rank-priority-guard.png', fullPage: false });
await browser.close();
