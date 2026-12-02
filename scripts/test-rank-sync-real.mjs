// 真实数据验收：「我的」→「同步历史排行榜」直接打线上镜像库（不打源站）
// 用法：node scripts/test-rank-sync-real.mjs [url] [roleId]
import { chromium } from 'playwright';

const URL = process.argv[2] || 'https://jiatenghui.icu/#mine';
const ROLE_ID = process.argv[3] || '46126488';

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

await page.addInitScript(roleId => {
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', '13800138000');
    localStorage.setItem('huaxu_auth_player_name', '测试账号');
    localStorage.setItem('my_wz_last_sync', JSON.stringify({ roleId, serverId: '1000', area: null, ppc: null, at: Date.now() }));
    localStorage.removeItem('my_wz_scores');
}, ROLE_ID);

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.msh-rebuild', { timeout: 25000 });
const btn = page.locator('.msh-rebuild', { hasText: '同步历史排行榜' }).first();
await btn.click();
await page.waitForFunction(() => {
    const el = [...document.querySelectorAll('.msh-rebuild-msg')].map(e => e.textContent || '').join(' ');
    return /已核对|没有|失败|未初始化/.test(el);
}, { timeout: 40000 });

const msgs = await page.locator('.msh-rebuild-msg').allTextContents();
const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('my_wz_scores') || '[]'));
const real = stored.filter(s => !s.missing);
const first = real[0];
const rowText = await page.locator('.score-table tbody tr').first().innerText().catch(() => '');

console.log(JSON.stringify({
    url: URL,
    roleId: ROLE_ID,
    msgs,
    storedTotal: stored.length,
    storedReal: real.length,
    storedMissing: stored.length - real.length,
    firstRecord: first && {
        week: first.week, diff: first.diff, groupName: first.groupName, total: first.total,
        totalRank: first.totalRank, source: first.source,
        zones: (first.zones || []).map(z => ({ name: z.name, mech: z.mech, monster: z.monster, score: z.score, teamRank: z.teamRank, team: (z.team || []).map(t => `${t.name}${t.grade}`) }))
    },
    firstRowText: rowText.replace(/\s+/g, ' ').slice(0, 260),
    errors: errors.filter(e => !/502|401|Failed to load resource/.test(e)).slice(0, 4)
}, null, 2));

await page.screenshot({ path: 'docs/ui-audit/rank-sync-real.png', fullPage: false });
await browser.close();
