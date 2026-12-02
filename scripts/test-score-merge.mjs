// 纯函数回归：合并不得丢周（真实事故：登录时云端 3 周覆盖本地 20 周）
import { mergeScores, normalizeScores, MAX_KEEP } from '../src/utils/scores.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ✓ ${name}`); }
    else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};

const mk = (week, ts = 1000, extra = {}) => ({
    week, total: week * 1000, timestamp: ts,
    zones: [{ name: '区1', score: 100, team: [], times: 1 }], ...extra
});

// 1. 云端只有 3 周，本地 20 周 → 20 周
const local20 = Array.from({ length: 20 }, (_, i) => mk(580 + i, 1000 + i));
const cloud3 = [mk(598, 5000), mk(597, 5000), mk(596, 5000)];
let merged = mergeScores(local20, cloud3);
ok('本地 20 周 + 云端 3 周 = 20 周', merged.length === 20, `实际 ${merged.length}`);
ok('保留本地独有的周（580）', merged.some(s => s.week === '580'));
ok('按周降序', merged[0].week === '599' && merged[merged.length - 1].week === '580', `${merged[0].week}..${merged[merged.length - 1].week}`);

// 2. 云端 20 周，本地 3 周 → 20 周（换设备登录补齐）
merged = mergeScores(cloud3.slice(0, 3), local20);
ok('本地 3 周 + 云端 20 周 = 20 周', merged.length === 20, `实际 ${merged.length}`);

// 3. 同周冲突取 timestamp 新的
merged = mergeScores([mk(590, 100, { total: 111 })], [mk(590, 200, { total: 222 })]);
ok('同周取 timestamp 新的一条', merged.length === 1 && merged[0].total === 222, JSON.stringify(merged[0]));

// 4. 脏数据不炸
merged = mergeScores([null, 'x', { total: 1 }, mk(591)], [{ week: 591, zones: [] }]);
ok('丢弃无 week / 结构坏的条目', merged.length === 1 && merged[0].week === '591');

// 5. 数字/字符串 week 去重
merged = mergeScores([mk(592, 1)], [mk('592', 2)]);
ok('week 数字/字符串视为同一周', merged.length === 1 && merged[0].timestamp === 2);

// 6. 非法输入
ok('null 输入返回空数组', normalizeScores(null).length === 0 && mergeScores(undefined, undefined).length === 0);
ok('MAX_KEEP 至少覆盖展示用的 20 周', MAX_KEEP >= 20);

// 7. 本地为空时完全接受云端
merged = mergeScores([], cloud3);
ok('本地为空 → 全部来自云端', merged.length === 3);

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);