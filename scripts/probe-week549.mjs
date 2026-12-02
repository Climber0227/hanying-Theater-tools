import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });
const out = await page.evaluate(async () => {
    const { loadPlayerWarzoneHistory } = await import('/src/api/client.js');
    const h = await loadPlayerWarzoneHistory('27826672');
    const pick = [549, 548, 547].map(w => {
        const e = (h.rankings || []).find(x => String(x.warzone.activity) === String(w));
        if (!e) return { week: w, missing: true };
        return {
            week: w,
            range: `${e.warzone.start}~${e.warzone.end}`,
            challenge: e.warzone.challenge,
            score: e.rank.score,
            rank: e.rank.rank,
            zones: (e.rank.zones || []).map(z => {
                const full = (e.warzone.area.zones || []).find(f => String(f.id) === String(z.id)) || {};
                return { name: full.name, score: z.score, team: (z.characters || []).map(c => `${c.characterName}/${c.rank}`) };
            })
        };
    });
    return pick;
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
