// 用真实接口验证「从官方历史重建我的战区记录」
import { chromium } from 'playwright';

const PLAYER = process.env.PLAYER_ID || '27826672';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
page.on('pageerror', e => console.log('[pageerror]', e.message));
await page.goto('http://127.0.0.1:5173/#mine', { waitUntil: 'domcontentloaded' });

const out = await page.evaluate(async (playerId) => {
    const { loadPlayerWarzoneHistory } = await import('/src/api/client.js');
    const { buildWzRecords } = await import('/src/api/historyRebuild.js');
    const history = await loadPlayerWarzoneHistory(playerId);
    const recs = buildWzRecords(history, playerId);
    const first = recs[0];
    return {
        raw: (history.rankings || []).length,
        built: recs.length,
        weeks: recs.map(r => r.week).slice(0, 6).concat(['...', recs[recs.length - 1].week]),
        sample: {
            week: first.week, diff: first.diff, groupName: first.groupName, groupLevel: first.groupLevel,
            total: first.total, totalRank: first.totalRank,
            zones: first.zones.map(z => ({ name: z.name, score: z.score, mech: z.mech, monster: z.monster, team: z.team.length, first: z.team[0] && `${z.team[0].name}/${z.team[0].grade}/bp${z.team[0].bp}` }))
        }
    };
}, PLAYER);
console.log(JSON.stringify(out, null, 1));
await browser.close();
