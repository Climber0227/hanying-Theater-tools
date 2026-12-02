import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });
const out = await page.evaluate(async () => {
    const { loadPlayerWarzoneHistory } = await import('/src/api/client.js');
    const h = await loadPlayerWarzoneHistory('27826672');
    const rows = [];
    for (const e of (h.rankings || [])) {
        const zs = (e.rank.zones || []).map(z => {
            const full = (e.warzone.area.zones || []).find(f => String(f.id) === String(z.id)) || {};
            return { n: full.name, s: z.score };
        });
        const total = e.rank.score;
        const exactZone = zs.some(z => z.s === 5658995 || z.s === 4357427);
        if (exactZone || Math.abs(total - 10016422) < 20000) rows.push({ week: e.warzone.activity, challenge: e.warzone.challenge, total, rank: e.rank.rank, zs });
    }
    const allTotals = (h.rankings || []).map(e => ({ w: e.warzone.activity, c: e.warzone.challenge, t: e.rank.score })).sort((a,b)=>b.w-a.w);
    return { hits: rows, tail: allTotals.slice(0, 12) };
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
