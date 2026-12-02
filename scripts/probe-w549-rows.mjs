import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });
const out = await page.evaluate(async () => {
    const { loadWarzone } = await import('/src/api/client.js');
    const res = [];
    for (const week of [548, 549, 550, 551]) {
        try {
            const wz = await loadWarzone(13, week);
            const rows = (wz.rankings || []).map(r => ({ zone: r.zone, name: r.player && r.player.name, score: r.score, rank: r.rank }));
            const near = rows.filter(r => Math.abs(r.score - 5658995) < 1500000 || Math.abs(r.score - 4357427) < 1200000);
            res.push({ week, zones: wz.warzone.area.zones.map(z => `${z.id}:${z.name}`), rows: rows.length, near: near.slice(0, 6) });
        } catch (e) { res.push({ week, err: e.message }); }
    }
    return res;
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
