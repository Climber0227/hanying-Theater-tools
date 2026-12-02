// 校验镜像库与本地缓存（源站快照）是否一致：按玩家统计每周分数、区数、段位
// 用法：node scripts/verify-mirror.mjs [playerId] [from] [to]
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const PLAYER = process.argv[2] || '46126488';
const FROM = Number(process.argv[3] || 488);
const TO = Number(process.argv[4] || 9999);
const API = 'https://jiatenghui.icu/api/wz-ranks';
const CACHE_DIR = 'tmp/wz-ranks-cache';

// 1) 从缓存里扫出该玩家的每一周（缓存就是抓取当时的源站数据）
const files = (await readdir(CACHE_DIR)).filter(f => f.endsWith('.json'));
const fromCache = new Map();
for (const f of files) {
    const m = f.match(/^w(\d+)-d(\d+)\.json$/);
    if (!m) continue;
    const week = Number(m[1]);
    const diff = Number(m[2]);
    if (week < FROM || week > TO) continue;
    let data;
    try { data = JSON.parse(await readFile(path.join(CACHE_DIR, f), 'utf8')); } catch { continue; }
    if (!data || data.empty) continue;
    const row = (data.rows || []).find(r => String(r.playerId) === String(PLAYER));
    if (!row) continue;
    fromCache.set(week, {
        difficulty: diff,
        total: row.total,
        rank: row.rank,
        zones: (row.zones || []).map(z => z.score)
    });
}

// 2) 拉线上镜像库
const res = await fetch(`${API}?playerId=${PLAYER}`, { signal: AbortSignal.timeout(60000) });
const json = await res.json();
const weeks = (json.data && json.data.weeks) || [];
const cov = (json.data && json.data.coverage) || [];

const fromDb = new Map(weeks.filter(w => w.week >= FROM && w.week <= TO)
    .map(w => [w.week, { difficulty: Number(w.difficulty), total: w.total, rank: w.rank, zones: (w.zones || []).map(z => z.score) }]));

const onlyCache = [...fromCache.keys()].filter(w => !fromDb.has(w)).sort((a, b) => a - b);
const onlyDb = [...fromDb.keys()].filter(w => !fromCache.has(w)).sort((a, b) => a - b);
const mismatch = [];
for (const [w, a] of fromCache) {
    const b = fromDb.get(w);
    if (!b) continue;
    if (Number(a.total) !== Number(b.total) || a.difficulty !== b.difficulty || a.zones.join(',') !== b.zones.join(',')) {
        mismatch.push({ week: w, cache: a, db: b });
    }
}

const difficulties = new Set([...fromDb.values()].map(v => v.difficulty));
console.log(JSON.stringify({
    player: PLAYER,
    cacheWeeks: fromCache.size,
    dbWeeks: fromDb.size,
    coverageWeeks: cov.length,
    coverageRows: cov.reduce((a, w) => a + (w.rows || 0), 0),
    weekRangeInDb: fromDb.size ? [Math.min(...fromDb.keys()), Math.max(...fromDb.keys())] : null,
    difficultiesSeen: [...difficulties].sort((a, b) => a - b),
    onlyInCache: onlyCache.slice(0, 20),
    onlyInDb: onlyDb.slice(0, 20),
    mismatchCount: mismatch.length,
    mismatch: mismatch.slice(0, 3),
    sample: [...fromDb.entries()].sort((a, b) => b[0] - a[0]).slice(0, 3).map(([w, v]) => ({ week: w, ...v }))
}, null, 2));
