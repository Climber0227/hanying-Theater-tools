/**
 * 生成「环境 × 机制」每周的分数曲线（用于膨胀比分析）
 *
 * 数据源：tmp/wz-best/<week>.json（/servers/cn/warzone/{week}/16 的原始响应，传奇档 top100）
 * 输出：public/data/wz-env-curve.json
 *
 * 每个组合每周一条：
 *   max  —— 该周这个环境里的最高单区分数
 *   avg  —— 该周该环境 top100 的平均单区分数（更抗噪声）
 *   top10—— 前 10 名的均值
 *   n    —— 该周该环境上榜人数
 *   player/playerId/team —— 拿最高分那一行的玩家与阵容（tooltip 里展示）
 */
import fs from 'fs';
import path from 'path';
import { buildCharElementMap, entropyEnvFlip, envNameOf } from './lib/entropy-env.mjs';

const args = process.argv.slice(2);
const rawDir = (() => {
    const i = args.indexOf('--raw-dir');
    return i >= 0 && args[i + 1] ? args[i + 1] : 'tmp/wz-best';
})();
const OUT = 'public/data/wz-env-curve.json';

const RANK_TO_GRADE = { 1: 'B', 2: 'A', 3: 'S', 4: 'SS', 5: 'SSS', 6: 'SSS+' };

const mechOf = (desc) => {
    const s = String(desc || '');
    const cut = s.search(/[：:]/);
    return cut > 0 ? s.slice(0, cut).trim() : s.trim();
};

const teamOf = (entry) => (entry.characters || []).slice(0, 3).map(c => ({
    id: c.id,
    name: c.characterName || '',
    grade: RANK_TO_GRADE[c.rank] || '',
}));

const files = fs.existsSync(rawDir)
    ? fs.readdirSync(rawDir).filter(f => /^\d+\.json$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b))
    : [];
if (!files.length) {
    console.error(`没有找到原始响应：${rawDir}`);
    process.exit(1);
}

/** key → Map<week, Array<{score, player, playerId, team}>> */
const buckets = new Map();
const weekSet = new Set();
let skipped = 0;

for (const f of files) {
    const week = parseInt(f.replace('.json', ''), 10);
    let json;
    try {
        json = JSON.parse(fs.readFileSync(path.join(rawDir, f), 'utf8'));
    } catch {
        skipped++;
        continue;
    }
    const data = json?.data;
    if (!data?.warzone?.area?.zones || !Array.isArray(data.rankings)) {
        skipped++;
        continue;
    }
    weekSet.add(week);
    const zones = data.warzone.area.zones;
    const byId = new Map(zones.map(z => [z.id, z]));
    const entropy = zones.find(z => z.name === '熵钟异数');
    const entropyBuffs = entropy?.buffs?.map(b => b.name) || [];
    const charEl = buildCharElementMap(zones, data.rankings);
    const envFlip = entropyEnvFlip(entropy, data.rankings, charEl);

    for (const row of data.rankings) {
        const player = row.player || row.playerInfo || {};
        for (const entry of row.zones || []) {
            const meta = byId.get(entry.id);
            if (!meta || !(entry.score > 0)) continue;
            const isEntropy = meta.name === '熵钟异数';
            const env = isEntropy ? envNameOf(entry, entropy, entropyBuffs, envFlip) || meta.name : meta.name;
            const mech = mechOf(meta.description);
            if (!env || !mech) continue;
            const key = `${env}|${mech}`;
            if (!buckets.has(key)) buckets.set(key, new Map());
            const m = buckets.get(key);
            if (!m.has(week)) m.set(week, []);
            m.get(week).push({
                score: entry.score,
                player: player.name || '',
                playerId: player.id || '',
                team: teamOf(entry),
            });
        }
    }
}

const weeks = [...weekSet].sort((a, b) => a - b);
const series = {};
const envSet = new Set();
const mechSet = new Set();

for (const [key, m] of buckets) {
    const [env, mech] = key.split('|');
    envSet.add(env);
    mechSet.add(mech);
    const points = [...m.entries()]
        .map(([w, arr]) => {
            const sorted = [...arr].sort((a, b) => b.score - a.score);
            const nums = sorted.map(x => x.score);
            const sum = nums.reduce((a, b) => a + b, 0);
            const top10 = nums.slice(0, 10);
            const best = sorted[0];
            return {
                w,
                max: nums[0],
                avg: Math.round(sum / nums.length),
                top10: Math.round(top10.reduce((a, b) => a + b, 0) / top10.length),
                n: nums.length,
                player: best.player,
                playerId: best.playerId,
                team: best.team,
            };
        })
        .sort((a, b) => a.w - b.w);
    series[key] = points;
}

// --merge：CI 里 tmp/wz-best 只有刚抓的一两周，直接把整份文件覆盖掉会把历史曲线清空。
// 合并规则：本次抓到的周以最新结果为准，其余周沿用既有文件里的点。
const MERGE = args.includes('--merge');
let prev = null;
if (MERGE && fs.existsSync(OUT)) {
    try {
        prev = JSON.parse(fs.readFileSync(OUT, 'utf8'));
    } catch {
        console.warn('既有曲线文件解析失败，按全量重建处理');
    }
}
if (prev && prev.series) {
    const fresh = new Set([...weekSet].map(Number));
    let carried = 0;
    for (const [key, points] of Object.entries(prev.series)) {
        const kept = (points || []).filter(p => !fresh.has(Number(p.w)));
        if (!kept.length) continue;
        carried += kept.length;
        series[key] = (series[key] || []).concat(kept).sort((a, b) => a.w - b.w);
    }
    for (const w of prev.weekList || []) weekSet.add(Number(w));
    if (carried) console.log(`合并既有曲线：沿用 ${carried} 个历史数据点`);
}

const mergedWeeks = [...weekSet].sort((a, b) => a - b);
const mergedEnvs = new Set(envSet);
const mergedMechs = new Set(mechSet);
for (const key of Object.keys(series)) {
    const [env, mech] = key.split('|');
    mergedEnvs.add(env);
    mergedMechs.add(mech);
}

const payload = {
    generated: new Date().toISOString(),
    tier: 16,
    tierLabel: '传奇 (80-120)',
    weeks: mergedWeeks.length ? `${mergedWeeks[0]}–${mergedWeeks[mergedWeeks.length - 1]}` : '',
    weekList: mergedWeeks,
    envs: [...mergedEnvs].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')),
    mechs: [...mergedMechs].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')),
    series,
};

fs.mkdirSync('public/data', { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(payload));
const keys = Object.keys(series).length;
const pts = Object.values(series).reduce((a, b) => a + b.length, 0);
console.log(`覆盖 ${mergedWeeks.length} 周（本次解析 ${weeks.length} 周，跳过 ${skipped}），组合 ${keys} 个 / 数据点 ${pts} 个 → ${OUT}`);
if (prev && prev.weekList && mergedWeeks.length < prev.weekList.length) {
    console.warn(`⚠ 周次从 ${prev.weekList.length} 掉到 ${mergedWeeks.length}，请检查原始数据`);
}
