// 登录门禁 + 「未进前100」标记 的回归（打生产域名，真实接口）
// A) 未登录：#mine 的战区/幻痛历史不渲染，只显示「只存在云端，登录后查看」
// B) 已登录：有分数但没进前100 的记录显示「未进前100」，不是「未上榜」
// 用法：node scripts/test-login-gate.mjs [url]
import { chromium } from 'playwright';

const URL = process.argv[2] || 'https://jiatenghui.icu/#mine';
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
        ppc_scores: []
    }
};

const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];
const watch = page => {
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error' && !/50[0-9]|401|Failed to load resource/.test(m.text())) errors.push(m.text()); });
};

// ---------- A) 未登录 ----------
const anon = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
watch(anon);
await anon.route('**/api/user-data**', r => r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"unauthorized"}' }));
await anon.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('my_wz_scores', JSON.stringify([{
        week: '598', zones: [{ name: '暗影深林', score: 1234, team: [] }], total: 1234, totalRank: 5
    }]));
    localStorage.setItem('my_wz_last_sync', JSON.stringify({ roleId: '46126488', at: Date.now() }));
    localStorage.setItem('my_wz_rebuild_at', String(Date.now()));
});
await anon.goto(URL, { waitUntil: 'domcontentloaded' });
await anon.waitForTimeout(9000);
const anonLock = await anon.locator('.mine-empty-lock').count();
const anonLockText = await anon.locator('.mine-empty-lock').first().innerText().catch(() => '');
const anonRows = await anon.locator('.score-table tbody tr').count();

// ---------- B) 已登录 + 未进前100 ----------
const authed = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
watch(authed);
await authed.route('**/api/user-data**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(cloudPayload) }));
await authed.addInitScript(roleId => {
    localStorage.clear();
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_auth_player_name', '测试账号');
    localStorage.setItem('my_wz_last_sync', JSON.stringify({ roleId, serverId: '1000', at: Date.now() }));
    localStorage.setItem('my_wz_rebuild_at', String(Date.now()));
}, ROLE_ID);
await authed.goto(URL, { waitUntil: 'domcontentloaded' });
await authed.waitForTimeout(9000);
const rowsB = await authed.locator('.score-table tbody tr').count();
const warnCount = await authed.locator('.score-total-rank.warn, .score-cell-rank.warn').count();
const warnText = await authed.locator('.score-total-rank.warn').first().textContent().catch(() => '');
const offText = await authed.locator('.score-total-rank.off').first().textContent().catch(() => '');

const chipB = await authed.locator('.score-store').first().textContent().catch(() => '');

// ---------- C) 待上传状态 ----------
const pending = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
watch(pending);
// GET 正常、PUT 全挂 → 补传失败，chip 应该停在「待上传」
await pending.route('**/api/user-data**', r => {
    const m = r.request().method();
    if (m === 'GET') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(cloudPayload) });
    return r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' });
});
await pending.addInitScript(roleId => {
    localStorage.clear();
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_auth_player_name', '测试账号');
    localStorage.setItem('my_wz_last_sync', JSON.stringify({ roleId, serverId: '1000', at: Date.now() }));
    localStorage.setItem('my_wz_rebuild_at', String(Date.now()));
    localStorage.setItem('huaxu_scores_pending', JSON.stringify(['wz']));
}, ROLE_ID);
await pending.goto(URL, { waitUntil: 'domcontentloaded' });
await pending.waitForTimeout(4000);
const chipC = await pending.locator('.score-store').first().textContent().catch(() => '');

console.log(JSON.stringify({
    anon: { 只读提示: anonLock, 提示文本: anonLockText, 表格行数: anonRows },
    authed: { 表格行数: rowsB, 未进前100数: warnCount, 标记文本: warnText, 占位文本: offText, 归属: chipB },
    pending: { 归属: chipC },
    errors: errors.slice(0, 5)
}, null, 2));

await anon.screenshot({ path: 'docs/ui-audit/login-gate-anon.png', fullPage: false });
await authed.screenshot({ path: 'docs/ui-audit/login-gate-authed.png', fullPage: false });
await browser.close();
