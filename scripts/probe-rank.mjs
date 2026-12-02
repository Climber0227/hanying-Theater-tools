import { chromium } from 'playwright';
const PLAYER = process.env.PLAYER_ID || '27826672';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });
await page.evaluate((playerId) => {
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', playerId);
    localStorage.setItem('huaxu_scores_owner', playerId);
    localStorage.setItem('my_wz_scores', JSON.stringify([
        { week: '599', diff: '16', groupName: '传奇小队', groupLevel: '80 - 120', zones: [{ name: '猩红冰原', score: 46666902, team: [] }, { name: '火焰轮回', score: 43058256, team: [] }, { name: '熵钟异数', score: 34624755, team: [] }], total: 124349913, totalRank: 2, totalDiff: 0, timestamp: 1764000000000 }
    ]));
}, PLAYER);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.querySelector('.msh-rebuild-msg.done'), { timeout: 180000 }).catch(() => console.log('no done msg'));
await page.waitForTimeout(10000);
const info = await page.evaluate(() => {
    const list = JSON.parse(localStorage.getItem('my_wz_scores') || '[]');
    const withRank = list.filter(s => (s.zones || []).some(z => z.teamRank));
    return {
        weeks: list.length,
        weeksWithTeamRank: withRank.length,
        detail: withRank.slice(0, 3).map(s => ({ week: s.week, src: s.source || 'local', zones: s.zones.map(z => `${z.name}:${z.teamRank ? `#${z.teamRank.rank}/${z.teamRank.total}` : '-'}`) })),
        firstCells: Array.from(document.querySelectorAll('#mine-scores tbody tr')).slice(0, 3).map(tr => tr.innerText.replace(/\n/g, ' | ').slice(0, 150))
    };
});
console.log(JSON.stringify(info, null, 1));
await page.screenshot({ path: 'docs/ui-audit/rebuild-rank.png' });
await browser.close();
