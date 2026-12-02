import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });
const out = await page.evaluate(async () => {
    const { loadPlayerWarzoneHistory } = await import('/src/api/client.js');
    const h = await loadPlayerWarzoneHistory('27826672');
    const rows = (h.rankings || []).map(e => ({ w: e.warzone.activity, c: e.warzone.challenge, s: e.rank.score, r: e.rank.rank, start: e.warzone.start }));
    rows.sort((a, b) => a.w - b.w);
    return { first: rows.slice(0, 6), last: rows.slice(-3), count: rows.length };
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
