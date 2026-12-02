import { chromium } from 'playwright';
const legacy = {
    week: 549, diff: '13', groupName: '领袖小队', groupLevel: '80 - 120', challengeTimes: 1,
    zones: [
        { id: 5, name: '暗影深林', score: 5658995, mech: '合军聚众', monster: '群怪', teamRank: { rank: 1, total: 17 } },
        { id: 8, name: '火焰轮回', score: 4357427, mech: '困兽犹斗', monster: '单怪', teamRank: { rank: 1, total: 1 } }
    ],
    total: 10016422, totalRank: 48, timestamp: new Date('2025-12-21T20:00:00Z').getTime()
};
const official = {
    week: 549, diff: '16', groupName: '传奇小队', groupLevel: '80 - 120', source: 'kuro-history',
    zones: [
        { id: 5, name: '暗影深林', score: 13603815, team: [{ id: 1, name: '莉莉丝', grade: 'SSS' }] },
        { id: 8, name: '火焰轮回', score: 17024354, team: [{ id: 2, name: '薇拉', grade: 'SSS' }] },
        { id: 88, name: '熵钟异数', score: 18307835, team: [{ id: 3, name: '丽芙', grade: 'SSS+' }] }
    ],
    total: 48936004, totalRank: 35, timestamp: new Date('2025-12-21T10:00:00Z').getTime()
};
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.addInitScript(([a, b]) => {
    localStorage.setItem('my_wz_scores', JSON.stringify([a, b]));
}, [legacy, official]);
await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
const row = await page.evaluate(() => {
    const tr = [...document.querySelectorAll('.score-table tbody tr, table tbody tr')]
        .find(r => /第549周/.test(r.textContent || ''));
    if (!tr) return null;
    return {
        text: tr.innerText.replace(/\s+/g, ' ').slice(0, 200),
        src: tr.querySelector('.score-src') ? tr.querySelector('.score-src').textContent : null,
        zones: tr.querySelectorAll('.score-cell').length
    };
});
console.log(JSON.stringify(row, null, 1));
const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('my_wz_scores'))[0]);
console.log('stored zones:', (stored.zones || []).length, 'diff:', stored.diff, 'source:', stored.source);
await browser.close();
