import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const logs = [];
page.on('console', m => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', e => logs.push('[pageerror] ' + e.message));
await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);
const info = await page.evaluate(() => {
    const sec = document.querySelector('#mine-scores');
    return {
        weeks: JSON.parse(localStorage.getItem('my_wz_scores') || '[]').length,
        secHtmlLen: sec ? sec.innerHTML.length : -1,
        tables: document.querySelectorAll('#mine-scores table').length,
        rows: document.querySelectorAll('#mine-scores tbody tr').length,
        head: document.querySelector('#mine-scores .mine-section-header')?.innerText,
        firstCells: Array.from(document.querySelectorAll('#mine-scores tbody tr')).slice(0,2).map(tr => tr.innerText.replace(/\n/g,' | ').slice(0,120))
    };
});
console.log(JSON.stringify(info, null, 1));
console.log(logs.slice(0, 8).join('\n'));
await page.screenshot({ path: 'docs/ui-audit/rebuild-history-dom.png', fullPage: false });
await browser.close();
