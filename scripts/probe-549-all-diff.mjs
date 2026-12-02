import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });
const out = await page.evaluate(async () => {
    const { loadWarzone } = await import('/src/api/client.js');
    const found = [];
    for (let d = 16; d >= 1; d--) {
        try {
            const wz = await loadWarzone(d, 549);
            const rows = wz.rankings || [];
            for (const r of rows) {
                const zs = r.zones || [];
                for (const z of zs) {
                    if (z.score === 5658995 || z.score === 4357427) {
                        found.push({ diff: d, zone: z.id, score: z.score, name: r.player && r.player.name, id: r.player && r.player.id, total: r.score, rank: r.rank });
                    }
                }
                if (r.score === 10016422) found.push({ diff: d, totalMatch: true, name: r.player && r.player.name, id: r.player && r.player.id, rank: r.rank });
            }
        } catch (e) { /* skip */ }
    }
    return found;
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
