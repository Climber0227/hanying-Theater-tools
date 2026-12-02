// uid 落地链路回归：库街区同步 → 存本机 + 上云端 → 换设备（清本机）后仍能核对榜单
// 打生产域名，mock 云端 /api/user-data 与榜单接口，不碰真实库街区
import { chromium } from 'playwright';

const URL = process.argv[2] || 'https://jiatenghui.icu/#mine';
const ROLE_ID = '46126488';

const cloudStore = {};
let rankHits = 0; // 模拟服务端 user_data：PUT 进来的键值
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
    weeks: [{ week: 598, difficulty: 16, playerName: '摸鱼の仔仔', total: 1234567, rank: 88, zones: [], start: '2026-11-22T21:00:00Z', finish: '2026-11-29T10:00:00Z' }],
    coverage: [
        { week: 598, finish: '2026-11-29T10:00:00Z' },
        { week: 597, finish: '2026-11-22T10:00:00Z' }
    ]
    }
};

const wire = async page => {
    await page.route('**/api/user-data**', async route => {
        const req = route.request();
        if (req.method() === 'GET') {
            const data = {};
            Object.entries(cloudStore).forEach(([k, v]) => { data[k] = v; });
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data }) });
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
};

const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];

// ---- 设备 A：登录 + 已同步库街区（模拟 uid 已落库）----
const a = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
a.on('pageerror', e => errors.push(String(e)));
await wire(a);
await a.addInitScript(roleId => {
    localStorage.clear();
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_auth_player_name', '测试账号');
    localStorage.setItem('my_wz_last_sync', JSON.stringify({ roleId, serverId: '1000', at: Date.now() }));
    localStorage.setItem('my_wz_rebuild_at', String(Date.now()));
    // 直接构造「同步已完成」的状态：uid 已写过本机
    localStorage.setItem('huaxu_role_id', String(roleId));
    localStorage.setItem('huaxu_role_server', '1000');
}, ROLE_ID);
await a.goto(URL, { waitUntil: 'domcontentloaded' });
await a.waitForTimeout(3500);
const aRole = await a.evaluate(() => localStorage.getItem('huaxu_role_id'));

// 设备 A 的同步链路没法在测试里真跑（要真实库街区 token），
// 这里直接把「别的设备早就上传过 uid」的状态写进假云端，验证换设备能拉回来
cloudStore.role_id = ROLE_ID;
cloudStore.role_server = '1000';

// ---- 设备 B：只保留登录态，uid 本地被清（等价换设备）----
const b = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
b.on('pageerror', e => errors.push(String(e)));
b.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 120)); });
await wire(b);
await b.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_auth_player_name', '测试账号');
    localStorage.setItem('my_wz_rebuild_at', String(Date.now()));
});
await b.goto(URL, { waitUntil: 'domcontentloaded' });
await b.waitForTimeout(4000);
const bRole = await b.evaluate(() => localStorage.getItem('huaxu_role_id'));
const bBtn = b.locator('.msh-rebuild', { hasText: '同步历史排行榜' }).first();
await bBtn.click().catch(() => {});
await b.waitForTimeout(2500);
const bConsole = [];
const bMsg = await b.locator('.msh-rebuild-msg').first().textContent().catch(() => '');

console.log(JSON.stringify({
    deviceA_uid: aRole,
    cloudHasRole: cloudStore.role_id || null,
    deviceB_uid_after_login: bRole,
    deviceB_sync_msg: bMsg,
    rankHits,
    errors: errors.slice(0, 4)
}, null, 2));

await b.screenshot({ path: 'docs/ui-audit/uid-follow-device.png' });
await browser.close();
