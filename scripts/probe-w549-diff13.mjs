import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });
const out = await page.evaluate(async () => {
    const { loadWarzone } = await import('/src/api/client.js');
    const res = {};
    for (const diff of [13, 16]) {
        try {
            const wz = await loadWarzone(diff, 549);
            const zones = wz.warzone.area.zones.map(z => ({ id: z.id, name: z.name }));
            const hits = [];
            for (const z of zones) {
                const rows = (wz.rankings || []).filter(r => String(r.zone) === String(z.id));
                const s1 = rows.find(r => r.score === 5658995);
                const s2 = rows.find(r => r.score === 4357427);
                hits.push({ zone: z.name, total: rows.length, mine1: s1 ? s1.player.name + '/' + s1.rank : null, mine2: s2 ? s2.player.name + '/' + s2.rank : null });
            }
            res[diff] = { zones, hits, totalRanking: (wz.rankings || []).length };
        } catch (e) { res[diff] = 'ERR ' + e.message; }
    }
    return res;
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
