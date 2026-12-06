#!/usr/bin/env node
/**
 * 战区环境组合统计
 *
 * 一条样本 = 某周、某区、某条天气词条、该区的机制。
 * 熵钟异数每周带 2 条天气 → 拆成 2 条样本，各自计数（用户口径 m04179）。
 *
 * 用法：
 *   node scripts/wz-env-stats.mjs                        # 全部区间（488–最新）
 *   node scripts/wz-env-stats.mjs --from 560 --to 599     # 按周
 *   node scripts/wz-env-stats.mjs --start 2026-06-01 --end 2026-12-06   # 按日期（含端点）
 *   node scripts/wz-env-stats.mjs --top 30                # 控制台只打印前 30 行
 *
 * 产出：data/环境组合统计_<区间>.csv 与终端摘要
 */
import fs from 'node:fs';
import path from 'node:path';

const SOURCE = 'public/data/wz-env.json';

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (!a.startsWith('--')) continue;
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
            out[key] = next;
            i += 1;
        } else {
            out[key] = true;
        }
    }
    return out;
}

/** 把 YYYY-MM-DD 当成 Asia/Shanghai 当天 00:00 的毫秒时间戳 */
function dayStart(text) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || '').trim());
    if (!m) return null;
    // 东八区比 UTC 早 8 小时
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - 8 * 3600 * 1000;
}

function dayEnd(text) {
    const s = dayStart(text);
    return s == null ? null : s + 24 * 3600 * 1000 - 1;
}

const args = parseArgs(process.argv.slice(2));

if (!fs.existsSync(SOURCE)) {
    console.error(`缺少 ${SOURCE}，先跑 node scripts/build-wz-env.mjs`);
    process.exit(1);
}

const all = JSON.parse(fs.readFileSync(SOURCE, 'utf8'));
const fromWeek = args.from ? Number(args.from) : -Infinity;
const toWeek = args.to ? Number(args.to) : Infinity;
const startAt = dayStart(args.start);
const endAt = dayEnd(args.end);

if ((args.start && startAt == null) || (args.end && endAt == null)) {
    console.error('--start / --end 需要 YYYY-MM-DD');
    process.exit(1);
}

// 周区间按「该周与查询区间有交集」判定
const weeks = all.filter((w) => {
    if (!w.zones || !w.zones.length) return false;
    if (w.week < fromWeek || w.week > toWeek) return false;
    const ws = Date.parse(w.start);
    const we = Date.parse(w.finish);
    if (startAt != null && we < startAt) return false;
    if (endAt != null && ws > endAt) return false;
    return true;
});

if (!weeks.length) {
    console.error('区间内没有数据');
    process.exit(1);
}

/* ---------- 展开成样本 ---------- */
const samples = [];
for (const w of weeks) {
    w.zones.forEach((zone, idx) => {
        const mech = zone.mech || '(无机制)';
        const list = zone.weathers && zone.weathers.length ? zone.weathers : [{ name: '(无词条)' }];
        for (const we of list) {
            samples.push({
                week: w.week,
                start: w.start,
                finish: w.finish,
                pos: idx + 1,
                zone: zone.name,
                mech,
                weather: we.name || '(无词条)',
            });
        }
    });
}

/* ---------- 聚合 ---------- */
function aggregate(list, keyOf, describe) {
    const map = new Map();
    for (const s of list) {
        const key = keyOf(s);
        let row = map.get(key);
        if (!row) {
            row = { ...describe(s), count: 0, weeks: [], zones: new Set() };
            map.set(key, row);
        }
        row.count += 1;
        row.weeks.push(s.week);
        row.zones.add(s.zone);
    }
    return [...map.values()]
        .map((r) => ({
            ...r,
            zones: [...r.zones],
            first: Math.min(...r.weeks),
            last: Math.max(...r.weeks),
        }))
        .sort((a, b) => b.count - a.count || String(a.zone).localeCompare(String(b.zone)) || String(a.weather).localeCompare(String(b.weather)));
}

const byZone = aggregate(
    samples,
    (s) => `${s.zone}|${s.weather}|${s.mech}`,
    (s) => ({ zone: s.zone, weather: s.weather, mech: s.mech }),
);

const byWeather = aggregate(
    samples,
    (s) => `${s.weather}|${s.mech}`,
    (s) => ({ zone: '(全部区)', weather: s.weather, mech: s.mech }),
);

const byZoneOnly = aggregate(
    samples,
    (s) => `${s.zone}|${s.mech}`,
    (s) => ({ zone: s.zone, weather: '(不分词条)', mech: s.mech }),
);

/* ---------- 控制台摘要 ---------- */
const top = Number(args.top) || 25;
const weekLabel = `${weeks[0].week}–${weeks[weeks.length - 1].week}`;
const rangeLabel = args.start || args.end
    ? `${args.start || '最早'}~${args.end || '最新'}`
    : weekLabel;

console.log(`统计区间：${rangeLabel}（第 ${weekLabel} 周，共 ${weeks.length} 期）`);
console.log(`样本 ${samples.length} 条（区 × 天气词条；熵钟异数每周按 2 条算）`);
console.log(`组合数：区+天气+机制 ${byZone.length} 种 ｜ 天气+机制 ${byWeather.length} 种 ｜ 区+机制 ${byZoneOnly.length} 种`);
console.log(`同期平均每期 ${(samples.length / weeks.length).toFixed(2)} 条样本\n`);

const pad = (s, n) => {
    const str = String(s);
    let w = 0;
    for (const ch of str) w += /[\u4e00-\u9fa5]/.test(ch) ? 2 : 1;
    return str + ' '.repeat(Math.max(1, n - w));
};

console.log(`== 区 + 天气 + 机制（前 ${top}）`);
console.log(`${pad('区', 14)}${pad('天气词条', 16)}${pad('机制', 14)}次数  首次/最近周`);
for (const r of byZone.slice(0, top)) {
    console.log(`${pad(r.zone, 14)}${pad(r.weather, 16)}${pad(r.mech, 14)}${pad(r.count, 6)}${r.first} / ${r.last}`);
}

console.log(`\n== 天气 + 机制（前 ${top}）`);
console.log(`${pad('天气词条', 16)}${pad('机制', 14)}次数  出现过的区`);
for (const r of byWeather.slice(0, top)) {
    console.log(`${pad(r.weather, 16)}${pad(r.mech, 14)}${pad(r.count, 6)}${r.zones.join('、')}`);
}

/* ---------- CSV ---------- */
const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
const csvOf = (rows, head, mapRow) => '\uFEFF' + [head.join(',')].concat(rows.map((r) => mapRow(r).join(','))).join('\n');

fs.mkdirSync('data', { recursive: true });
const tag = (args.start || args.end)
    ? `${(args.start || 'begin').replace(/-/g, '')}-${(args.end || 'now').replace(/-/g, '')}`
    : `${weeks[0].week}-${weeks[weeks.length - 1].week}`;

const fileZone = `data/环境组合统计_${tag}.csv`;
fs.writeFileSync(
    fileZone,
    csvOf(byZone, ['区', '天气词条', '机制', '出现次数', '首次周', '最近周', '涉及周'], (r) => [
        esc(r.zone), esc(r.weather), esc(r.mech), r.count, r.first, r.last, esc(r.weeks.join(' ')),
    ]),
);

const fileWeather = `data/天气机制统计_${tag}.csv`;
fs.writeFileSync(
    fileWeather,
    csvOf(byWeather, ['天气词条', '机制', '出现次数', '出现过的区'], (r) => [
        esc(r.weather), esc(r.mech), r.count, esc(r.zones.join(' ')),
    ]),
);

const fileWeekly = `data/每周明细_${tag}.csv`;
fs.writeFileSync(
    fileWeekly,
    csvOf(samples, ['周', '开始', '结束', '区序', '区', '天气词条', '机制'], (s) => [
        s.week, esc(s.start), esc(s.finish), s.pos, esc(s.zone), esc(s.weather), esc(s.mech),
    ]),
);

// 给 xlsx 生成用的中间文件
const jsonFile = `data/wz-env-stats-${tag}.json`;
fs.writeFileSync(jsonFile, JSON.stringify({
    range: rangeLabel,
    weekFrom: weeks[0].week,
    weekTo: weeks[weeks.length - 1].week,
    weeks: weeks.length,
    samples: samples.length,
    byZone,
    byWeather,
    byZoneOnly,
    weekly: samples,
}, null, 2));

console.log(`\n已写出：\n  ${fileZone}\n  ${fileWeather}\n  ${fileWeekly}\n  ${jsonFile}`);
