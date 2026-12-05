// 复现：登录后「本周分数」是否渲染 + 「同步分数」按钮是否有反馈
import { chromium } from 'playwright';

const SITE = 'https://jiatenghui.icu/#mine';
const ROLE = { roleId: 46126488, serverId: '1000', roleName: '原审纽币' };

const AREA = {
    code: 200,
    data: {
        groupName: '传奇小队',
        groupLevel: '80 - 120',
        areaInfo: {
            totalPoint: 48000000,
            totalChallengeTimes: 12,
            stageFightInfoList: [
                {
                    stageName: '暗影深林', point: 16000000, totalNum: 4,
                    areaBuffFightInfoList: [{
                        buffName: '合军聚众', point: 16000000, fightTime: 62,
                        bodyList: [
                            { bodyInfo: { grade: 'SSS', body: { bodyName: '比安卡', bodyId: '101' } } },
                            { bodyInfo: { grade: 'SS', body: { bodyName: '莉莉丝', bodyId: '102' } } }
                        ]
                    }]
                },
                {
                    stageName: '火焰轮回', point: 15000000, totalNum: 4,
                    areaBuffFightInfoList: [{
                        buffName: '困兽犹斗', point: 15000000, fightTime: 55,
                        bodyList: [{ bodyInfo: { grade: 'SS', body: { bodyName: '七实', bodyId: '201' } } }]
                    }]
                },
                {
                    stageName: '熵钟异数', point: 17000000, totalNum: 4,
                    areaBuffFightInfoList: [{
                        buffName: '合军聚众', point: 17000000, fightTime: 58,
                        bodyList: [{ bodyInfo: { grade: 'SSS', body: { bodyName: '露西亚', bodyId: '301' } } }]
                    }]
                }
            ]
        }
    }
};

const PPC = { code: 200, data: { prisonerCage: { bossFightInfoList: [{ boss: { name: '塞壬' }, totalPoint: 3334444 }] } } };
const ACCOUNT = { code: 200, data: { roleName: '原审纽币', serverName: '星火之渊', level: 120, rank: 43 } };
const WARZONE = {
    status: 'success',
    data: {
        warzone: { activity: 599, challenge: 16, start: '2026-11-29T21:00:00Z', end: '2026-12-06T10:00:00Z', area: { zones: [{ id: '5', name: '暗影深林', description: '合军聚众：…', buffs: [] }] } },
        rankings: [],
        activities: []
    }
};

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1200 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));

await page.route('**/api/user-data**', r => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ status: 'success', data: { kuro_token: 'V'.repeat(60), kuro_phone: '19530130925', role_id: '46126488', role_name: '原审纽币' } })
}));
await page.route('**/api.kurobbs.com/**', r => {
    const u = r.request().url();
    let body = { code: 200, data: {} };
    if (u.includes('/gamer/role/list')) body = { code: 200, data: [ROLE] };
    else if (u.includes('/roleBox/area')) body = AREA;
    else if (u.includes('/roleBox/prisonerCage')) body = PPC;
    else if (u.includes('/roleBox/accountData')) body = ACCOUNT;
    else if (u.includes('/roleBox/refreshData')) body = { code: 200, data: {} };
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
});
await page.route('**/api/huaxu?path=/servers/cn/warzone/current/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(WARZONE) }));
await page.route('**/api/wz-ranks?**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: { weeks: [], coverage: [] } }) }));
await page.route('**/api/wz-scores?**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: { weeks: [] } }) }));

await page.addInitScript(() => {
    localStorage.setItem('huaxu_auth_token', 'f'.repeat(64));
    localStorage.setItem('huaxu_auth_player_id', '28135091899');
    localStorage.setItem('huaxu_auth_player_name', '28135091899');
    localStorage.setItem('huaxu_scores_owner', '28135091899');
    localStorage.setItem('kurobbs_token', 'V'.repeat(60));
    localStorage.setItem('kurobbs_phone', '19530130925');
    localStorage.setItem('kurobbs_bound_user', '28135091899');
    localStorage.setItem('huaxu_role_id', '46126488');
    localStorage.setItem('huaxu_role_name', '原审纽币');
    localStorage.setItem('huaxu_role_server', '1000');
    localStorage.removeItem('my_wz_last_sync');
    localStorage.removeItem('my_wz_scores');
});

await page.goto(SITE, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(9000);

const read = () => page.evaluate(() => {
    const txt = sel => { const el = document.querySelector(sel); return el ? el.innerText.replace(/\s+/g, ' ').trim() : null; };
    return {
        toast: txt('.mine-toast'),
        weekCard: txt('.week-score-card') || txt('.wz-week-card') || txt('.week-card'),
        blockTitles: [...document.querySelectorAll('.mine-section h3, .section-title')].map(e => e.innerText.trim()).slice(0, 12),
        has48m: document.body.innerText.includes('48,000,000'),
        hasZone: document.body.innerText.includes('暗影深林'),
        btn: txt('.head-sync-btn'),
        bodyHead: document.body.innerText.replace(/\s+/g, ' ').slice(0, 260),
        scores: (() => { try { return JSON.parse(localStorage.getItem('my_wz_scores') || '[]').length; } catch { return -1; } })()
    };
});

console.log('登录后自动同步:', JSON.stringify(await read(), null, 1));

// 点一次同步按钮
const btn = page.locator('.head-sync-btn').first();
if (await btn.count()) {
    await btn.click();
    await page.waitForTimeout(6000);
    console.log('点按钮后:', JSON.stringify(await read(), null, 1));
}
console.log('errors:', JSON.stringify(errs));
await page.screenshot({ path: 'docs/ui-audit/week-sync-repro.png', fullPage: false });
await browser.close();
