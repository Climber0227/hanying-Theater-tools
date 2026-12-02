// 登录门禁 + 「未进前100」标记 的回归
// A) 未登录：#mine 的战区/幻痛历史不渲染，只显示「只存在云端，登录后查看」
// B) 已登录：有分数但没进前100 的记录显示「未进前100」，不是「未上榜」
// 用法：node scripts/test-login-gate.mjs [url]
import { chromium } from 'playwright';

const URL = process.argv[2] || 'http://localhost:5173/#mine';
const ROLE_ID = '46126488';

const cloudPayload = {
    status: 'success',
    data: {
        wz_scores: [{
            week: '599', diff: '16', groupName: '传奇小队', groupLevel: '80 - 120',
            zones: [{ name: '暗影深林', score: 8800000, team: [{ name: '比安卡', grade: 'SSS' }], times: 2 }],
            total: 8800000, totalRank: 0, totalDiff: 240000, timestamp: Date.now(),
            challengeTimes: 2, roleId: ROLE_ID
        }],
        ppc_scores: [{
            week: 599, bosses: [{ name: 'Boss1', score: 300000 }], total: 300000, timestamp: Date.now()
        }],
        kuro_token: '', kuro_phone: ''
    }
};

const browser = await chromium.launch({ channel: 'chrome' });

// ---------- A) 未登录 ----------
const anon = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errorsA = [];
anon.on('pageerror', e => errorsA.push(String(e)));
await anon.route('**/api/user-data**', r => r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"unauthorized"}' }));
await anon.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('my_wz_scores', JSON.stringify([{
        week: '598', zones: [{ name: '暗影深林', score: 1234, team: [] }], total: 1234, totalRank: 5
    }]));
});
await anon.goto(URL, { waitUntil: 'domcontentloaded' });
await anon.waitForTimeout(2500);
const anonText = await anon.locator('.mine-section').first().innerText().catch(() => '');
const anonRows = await anon.locator('.score-table tbody tr').count();
const anonLock = await anon.locator('.mine-empty-lock').count();

// ---------- B) 已登录 + 未进前100 ----------
const authed = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errorsB = [];
authed.on('pageerror', e => errorsB.push(String(e)));
await authed.route('**/api/user-data**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(cloudPayload) }));
await authed.route('**api.huaxu.app/**', r => r.abort());
await authed.route('**/api/wz-ranks?**', r => r.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"success","data":{"weeks":[],"coverage":[]}}' }));
await authed.addInitScript(roleId => {
    localStorage.clear();
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_auth_player_name', '测试账号');
    localStorage.setItem('my_wz_last_sync', JSON.stringify({ roleId, serverId: '1000', at: Date.now() }));
    localStorage.setItem('my_wz_rebuild_at', String(Date.now()));   // 关掉自动补全，避免真实接口把用例数据冲掉
}, ROLE_ID);
await authed.goto(URL, { waitUntil: 'domcontentloaded' });
await authed.waitForTimeout(3000);
const badgeWarn = await authed.locator('.score-total-rank.warn, .score-cell-rank.warn').count();
const badgeText = await authed.locator('.score-total-rank.warn').first().textContent().catch(() => '');
const rowsB = await authed.locator('.score-table tbody tr').count();

console.log(JSON.stringify({
    anon: {
        显示只读提示: anonLock > 0,
        表格行数: anonRows,
        摘要: anonText.replace(/\s+/g, ' ').slice(0, 120),
        errors: errorsA.slice(0, 3)
    },
    authed: {
        行数: rowsB,
        未进前100标记数: badgeWarn,
        标记文本: badgeText,
        errors: errorsB.slice(0, 3)
    }
}, null, 2));

await anon.screenshot({ path: 'docs/ui-audit/login-gate-anon.png', fullPage: false });
await authed.screenshot({ path: 'docs/ui-audit/login-gate-authed.png', fullPage: false });
await browser.close();
