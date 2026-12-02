import { chromium } from 'playwright';
const PLAYER = process.env.PLAYER_ID || '27826672';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });
await page.evaluate((playerId) => {
    localStorage.setItem('huaxu_auth_token', 'test-token');
    localStorage.setItem('huaxu_auth_player_id', playerId);
    localStorage.setItem('huaxu_scores_owner', playerId);
    localStorage.removeItem('my_wz_scores');
    localStorage.removeItem('my_wz_rebuild_at');
}, PLAYER);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.querySelector('.msh-rebuild-msg.done'), { timeout: 180000 });
await page.waitForTimeout(9000);
const before = await page.evaluate(() => {
    const list = JSON.parse(localStorage.getItem('my_wz_scores') || '[]');
    return { weeks: list.length, withRank: list.filter(s => (s.zones || []).some(z => z.teamRank)).length };
});
const btns = await page.$$('#mine-scores button.score-cell-rank');
console.log('on-demand buttons:', btns.length);
if (btns.length) {
    await btns[0].click();
    await page.waitForFunction(() => !document.querySelector('.msh-rebuild-msg.running'), { timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(1500);
}
const after = await page.evaluate(() => {
    const list = JSON.parse(localStorage.getItem('my_wz_scores') || '[]');
    const w = list.find(s => (s.zones || []).some(z => z.teamRank) && s.week < '590');
    return { withRank: list.filter(s => (s.zones || []).some(z => z.teamRank)).length, sample: w && { week: w.week, zones: w.zones.map(z => z.teamRank ? `#${z.teamRank.rank}/${z.teamRank.total}` : '-') } };
});
console.log('before:', JSON.stringify(before), 'after:', JSON.stringify(after));
console.log('errors:', errs.slice(0, 5));
await page.screenshot({ path: 'docs/ui-audit/rebuild-ondemand.png' });
await browser.close();
