import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });
const out = await page.evaluate(async () => {
    const { loadWarzone } = await import('/src/api/client.js');
    const wz = await loadWarzone(13, 549);
    const rows = wz.rankings || [];
    const shape = rows[0] ? Object.keys(rows[0]) : [];
    const hits = [];
    for (const r of rows) {
        const zs = r.zones || [];
        for (const z of zs) {
            if (z.score === 5658995 || z.score === 4357427) {
                hits.push({ name: r.player && r.player.name, id: r.player && r.player.id, zone: z.id, score: z.score, total: r.score, rank: r.rank });
            }
        }
    }
    return { shape, sample: rows[0], hits, count: rows.length };
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
