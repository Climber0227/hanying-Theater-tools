import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });
const out = await page.evaluate(async () => {
    const { loadWarzone } = await import('/src/api/client.js');
    const wz = await loadWarzone(13, 549);
    const rows = (wz.rankings || []).map(r => ({ zone: r.zone, rank: r.rank, score: r.score, name: r.player && r.player.name, id: r.player && r.player.id }));
    const totals = {};
    for (const r of rows) {
        const k = r.id; if (!k) continue;
        totals[k] = totals[k] || { name: r.name, id: k, total: 0, parts: {} };
        totals[k].total += r.score || 0;
        totals[k].parts[r.zone] = r.score;
    }
    const list = Object.values(totals).sort((a, b) => b.total - a.total);
    const idx = list.findIndex(x => Math.abs(x.total - 10016422) < 200000);
    return {
        zoneRows: rows.map(r => `${r.zone}|${r.rank}|${r.score}|${r.name}`),
        near48: idx >= 0 ? list.slice(Math.max(0, idx - 2), idx + 3) : list.slice(45, 51)
    };
});
console.log(JSON.stringify(out.zoneRows, null, 0));
console.log('---');
console.log(JSON.stringify(out.near48, null, 1));
await browser.close();
