// 线上验收：生产域名 + 生产构建，走真实 API 重建历史
import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errs = [];
page.on('pageerror', e => errs.push('[pageerror] ' + e.message));
page.on('console', m => { if (m.type() === 'error') errs.push('[console] ' + m.text().slice(0, 160)); });

await page.goto('https://jiatenghui.icu/#mine', { waitUntil: 'domcontentloaded', timeout: 60000 });
const asset = await page.evaluate(() => Array.from(document.scripts).map(s => s.src).find(s => /index-/.test(s)));
await page.evaluate(() => {
    localStorage.setItem('my_wz_last_sync', JSON.stringify({ roleId: 27826672, serverId: 1001, area: null, ppc: null, at: Date.now() }));
    localStorage.removeItem('my_wz_scores');
    localStorage.removeItem('my_wz_rebuild_at');
});
await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
const hasBtn = await page.waitForSelector('.msh-rebuild', { timeout: 30000 }).then(() => true).catch(() => false);
const done = await page.waitForFunction(() => document.querySelector('.msh-rebuild-msg.done'), { timeout: 120000 }).then(() => true).catch(() => false);
await page.waitForTimeout(6000);
const state = await page.evaluate(() => {
    const list = JSON.parse(localStorage.getItem('my_wz_scores') || '[]');
    const msg = document.querySelector('.msh-rebuild-msg');
    return {
        weeks: list.length,
        newest: list[0] && String(list[0].week),
        oldest: list[list.length - 1] && String(list[list.length - 1].week),
        msg: msg && msg.innerText,
        rows: document.querySelectorAll('#mine-scores tbody tr').length,
        withRank: list.filter(s => (s.zones || []).some(z => z.teamRank)).length,
        firstRow: (document.querySelector('#mine-scores tbody tr') || { innerText: '' }).innerText.replace(/\s+/g, ' ').slice(0, 120)
    };
});
await page.screenshot({ path: 'docs/ui-audit/live-rebuild.png' });
console.log('asset:', asset);
console.log('button:', hasBtn, 'doneMsg:', done);
console.log(JSON.stringify(state, null, 1));
console.log('errors:', errs.slice(0, 6));
await browser.close();
