// 端到端：3 周旧数据 → 自动补全 → 渲染 89 周 + 按钮状态
import { chromium } from 'playwright';

const PLAYER = process.env.PLAYER_ID || '27826672';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });

await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });
await page.evaluate((playerId) => {
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', playerId);
    localStorage.setItem('huaxu_auth_player_name', '测试');
    localStorage.setItem('huaxu_scores_owner', playerId);
    localStorage.setItem('my_wz_scores', JSON.stringify([
        { week: '599', diff: '16', groupName: '传奇小队', groupLevel: '80 - 120', challengeTimes: 3,
          zones: [{ name: '猩红冰原', score: 46666902, team: [], times: 0 },
                  { name: '火焰轮回', score: 43058256, team: [], times: 0 },
                  { name: '熵钟异数', score: 34624755, team: [], times: 0 }],
          total: 124349913, totalRank: 2, totalDiff: 0, timestamp: 1764000000000 },
        { week: '598', diff: '16', groupName: '传奇小队', groupLevel: '80 - 120', zones: [{ name: 'A', score: 1, team: [] }], total: 1, totalRank: 9, totalDiff: 0, timestamp: 1763000000000 },
        { week: '597', diff: '16', groupName: '传奇小队', groupLevel: '80 - 120', zones: [{ name: 'A', score: 1, team: [] }], total: 1, totalRank: 9, totalDiff: 0, timestamp: 1762000000000 }
    ]));
    localStorage.removeItem('my_wz_rebuild_at');
}, PLAYER);

await page.reload({ waitUntil: 'domcontentloaded' });
const btn = await page.waitForSelector('.msh-rebuild', { timeout: 20000 });
const label0 = await btn.innerText();
await page.waitForSelector('.msh-rebuild-msg', { timeout: 60000 });
await page.waitForFunction(() => {
    const el = document.querySelector('.msh-rebuild-msg');
    return el && !el.classList.contains('running');
}, { timeout: 120000 });

const result = await page.evaluate(() => {
    const list = JSON.parse(localStorage.getItem('my_wz_scores') || '[]');
    const rows = document.querySelectorAll('#mine-scores .score-table tbody tr, #mine-scores tbody tr');
    const msg = document.querySelector('.msh-rebuild-msg');
    const w599 = list.find(s => String(s.week) === '599');
    return {
        weeks: list.length,
        rows: rows.length,
        msg: msg ? msg.innerText : '',
        msgClass: msg ? msg.className : '',
        newest: list[0] && list[0].week,
        oldest: list[list.length - 1] && list[list.length - 1].week,
        w599: w599 && { zones: w599.zones.length, team: (w599.zones[0].team || []).length, first: w599.zones[0].team[0] && w599.zones[0].team[0].name, monster: w599.zones[0].monster, total: w599.total, totalRank: w599.totalRank }
    };
});
try { await page.waitForSelector('#mine-scores tbody tr', { timeout: 45000 }); } catch { console.log('no table rows'); }
const state = await page.evaluate(() => ({ empty: !!document.querySelector('#mine-scores .mine-skeleton'), rows: document.querySelectorAll('#mine-scores tbody tr').length }));
console.log('state after wait:', JSON.stringify(state));
await page.screenshot({ path: 'docs/ui-audit/rebuild-history.png', fullPage: false });
console.log('button first label:', label0);
console.log(JSON.stringify(result, null, 1));
console.log('errors:', errors.slice(0, 5));
await browser.close();
