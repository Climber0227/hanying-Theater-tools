// 浏览器内验证：云端旧快照不再覆盖本地历史；换账号不再串号
// 用法: node scripts/test-score-merge-browser.mjs
import { chromium } from 'playwright';

const URL = process.env.APP_URL || 'http://127.0.0.1:5173/';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ✓ ${name}`); }
    else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
page.on('pageerror', e => console.log('  [pageerror]', e.message));
await page.goto(URL + '#mine', { waitUntil: 'domcontentloaded' });

const mk = (week, ts) => ({ week, total: week * 1000, timestamp: ts, zones: [{ name: '区1', score: 100, team: [], times: 1 }] });

const r1 = await page.evaluate(async (mkSrc) => {
    const mk = eval(mkSrc);
    const { auth } = await import('/src/api/auth.js');
    const local20 = Array.from({ length: 20 }, (_, i) => mk(580 + i, 1000 + i));
    localStorage.setItem('my_wz_scores', JSON.stringify(local20));
    // 云端是很久以前的 3 周旧快照
    const cloud3 = [mk(598, 1), mk(597, 1), mk(596, 1)];
    auth._applyCloudData({ wz_scores: cloud3, ppc_scores: [mk(200, 1)] });
    const after = JSON.parse(localStorage.getItem('my_wz_scores'));
    return { n: after.length, has580: after.some(s => String(s.week) === '580'), needPush: !!auth._scoresNeedPush };
}, mk.toString());

ok('云端 3 周不再覆盖本地 20 周', r1.n === 20, `实际 ${r1.n}`);
ok('本地独有的周仍在（580）', r1.has580);
ok('检测到本地更全 → 标记回传云端', r1.needPush === true);

const r2 = await page.evaluate(async (mkSrc) => {
    const mk = eval(mkSrc);
    const { auth } = await import('/src/api/auth.js');
    // 上一个账号 A 留下的数据
    localStorage.setItem('huaxu_scores_owner', 'A');
    localStorage.setItem('my_wz_scores', JSON.stringify([mk(590, 1), mk(591, 1)]));
    localStorage.setItem('my_ppc_scores', JSON.stringify([mk(90, 1)]));
    auth.playerId = 'B';
    auth._adoptScores();
    const wz = JSON.parse(localStorage.getItem('my_wz_scores') || '[]');
    const ppc = JSON.parse(localStorage.getItem('my_ppc_scores') || '[]');
    const owner = localStorage.getItem('huaxu_scores_owner');
    // 再调一次：同一账号不应再被清
    auth._adoptScores();
    const wz2 = JSON.parse(localStorage.getItem('my_wz_scores') || '[]');
    return { wz: wz.length, ppc: ppc.length, owner, wz2: wz2.length };
}, mk.toString());

ok('换账号清掉上一个人的分数', r2.wz === 0 && r2.ppc === 0);
ok('归属改写为当前账号', r2.owner === 'B');

const r3 = await page.evaluate(async () => {
    const { auth } = await import('/src/api/auth.js');
    localStorage.setItem('my_wz_scores', JSON.stringify([{ week: 592, total: 1, timestamp: 2, zones: [{ name: '区1', score: 1, team: [], times: 1 }] }]));
    auth.playerId = 'B';
    auth._adoptScores(); // owner 已是 B → 不清
    const kept = JSON.parse(localStorage.getItem('my_wz_scores') || '[]');
    return kept.length;
});
ok('同一账号重复登录不清本地数据', r3 === 1, `实际 ${r3}`);

const r4 = await page.evaluate(async () => {
    const store = await import('/src/api/scoreStore.js');
    const one = { week: 592, total: 5, timestamp: 5, zones: [{ name: '区1', score: 5, team: [], times: 1 }] };
    const two = { week: 593, total: 6, timestamp: 6, zones: [{ name: '区1', score: 6, team: [], times: 1 }] };
    localStorage.setItem('my_wz_scores', JSON.stringify([one]));
    // 两次近乎并发的写盘（模拟 backfill 与 recalc 抢快照）
    const a = store.writeScores('wz', [two], { sync: false });
    const b = store.writeScores('wz', [one], { sync: false });
    const merged = store.readScores('wz').map(s => s.week);
    // 字符串/数字 week 删除
    store.removeScore('wz', 593);
    const afterDel = store.readScores('wz').map(s => s.week);
    return { merged, afterDel, a: a.length, b: b.length };
});
ok('并发写盘不互相覆盖', r4.merged.length === 2 && r4.merged.join(',') === '593,592', JSON.stringify(r4.merged));
ok('数字 week 也能删掉字符串记录', r4.afterDel.join(',') === '592', JSON.stringify(r4.afterDel));

await browser.close();
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);