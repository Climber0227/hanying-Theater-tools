// 验证：换账号后「未绑定」错误提示 & 云端恢复后自动变成已绑定
import { chromium } from 'playwright';

const SITE = 'https://jiatenghui.icu/#mine';

const WEEKS = [
    { week: 599, diff: '16', groupName: '传奇小队', groupLevel: '80 - 120', total: 12345678, totalRank: 9, roleId: '46126488', timestamp: Date.now(), zones: [{ id: '5', name: '暗影深林', score: 4321098 }] },
    { week: 598, diff: '16', groupName: '传奇小队', groupLevel: '80 - 120', total: 11000000, totalRank: 0, roleId: '46126488', timestamp: Date.now(), zones: [{ id: '8', name: '火焰轮回', score: 3900000 }] }
];

async function run({ seedPhone, cloud }) {
    const browser = await chromium.launch({ channel: 'chrome' });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.route('**/api/user-data**', async route => {
        if (!cloud) return route.fulfill({ status: 401, contentType: 'application/json', body: '{"status":"error","message":"unauthorized"}' });
        return route.fulfill({
            status: 200, contentType: 'application/json',
            body: JSON.stringify({
                status: 'success',
                data: {
                    kuro_token: 'T'.repeat(60),
                    kuro_phone: '19530130925',
                    role_id: '46126488',
                    role_name: '原审纽币',
                    'wz_scores:46126488': WEEKS
                }
            })
        });
    });
    await page.addInitScript(([phone, weeks]) => {
        localStorage.setItem('huaxu_auth_token', 'f'.repeat(64));
        localStorage.setItem('huaxu_auth_player_id', '28135091899');
        localStorage.setItem('huaxu_auth_player_name', '28135091899');
        localStorage.setItem('huaxu_scores_owner', '28135091899');
        localStorage.setItem('my_wz_rank_sync_at', String(Date.now()));
        localStorage.setItem('my_wz_rebuild_at', String(Date.now()));
        localStorage.setItem('my_wz_last_sync', JSON.stringify({ roleId: '46126488', at: Date.now() }));
        if (phone) localStorage.setItem('kurobbs_phone', phone);
        if (weeks && weeks.length) localStorage.setItem('my_wz_scores', JSON.stringify(weeks));
    }, [seedPhone, WEEKS]);
    await page.goto(SITE, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3500);

    const info = await page.evaluate(() => {
        const onb = document.querySelector('.mine-onboard');
        const meta = document.querySelector('.meta-state');
        const chip = document.querySelector('.ma-uid');
        const table = document.querySelector('.score-history-table');
        return {
            onboard: onb ? onb.innerText.replace(/\s+/g, ' ').trim() : null,
            meta: meta ? meta.innerText.trim() : null,
            uid: chip ? chip.innerText.trim() : null,
            rows: table ? table.querySelectorAll('tbody tr').length : 0,
            first: table ? (table.querySelector('tbody tr') || {}).innerText?.replace(/\s+/g, ' ').trim().slice(0, 80) : null
        };
    });
    await page.screenshot({ path: `docs/ui-audit/bound-${seedPhone ? 'phone' : 'fresh'}-${cloud ? 'cloud' : 'nocdn'}.png` });
    await browser.close();
    return info;
}

const a = await run({ seedPhone: '19530130925', cloud: false });
console.log('A 有手机号、云端 401（换账号后）:', JSON.stringify(a, null, 1));
const b = await run({ seedPhone: null, cloud: true });
console.log('B 无本地 token、云端可恢复:', JSON.stringify(b, null, 1));
