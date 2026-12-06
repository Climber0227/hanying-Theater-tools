/**
 * 生成「每个环境 × 机制」的历史最高单区分数
 *
 * 数据源：tmp/wz-best/<week>.json（/servers/cn/warzone/{week}/16 的原始响应，传奇档 top100）
 * 输出：public/data/wz-zone-best.json
 *
 * 口径：
 *   - 一条记录 = 某玩家某周某个区的分数（熵钟异数按 environment 下标取到具体环境名）
 *   - 同一「环境|机制」只保留最高的那一条，并记录周号 / 玩家 / 阵容
 *   - 只统计传奇（难度 16）档：熵钟异数只在 16/15 出现，且 16 档分数上限最高
 *
 * 用法：
 *   node scripts/build-wz-zone-best.mjs                      # 全量重建（raw 目录需覆盖所有周）
 *   node scripts/build-wz-zone-best.mjs --merge              # 增量：在已有结果上只更新新高分
 */
import fs from 'fs';
import path from 'path';
import { buildCharElementMap, entropyEnvFlip, envNameOf } from './lib/entropy-env.mjs';

const args = process.argv.slice(2);
const rawDir = (() => {
    const i = args.indexOf('--raw-dir');
    return i >= 0 && args[i + 1] ? args[i + 1] : 'tmp/wz-best';
})();
const MERGE = args.includes('--merge');
const OUT = 'public/data/wz-zone-best.json';

const mechOf = (desc) => {
    const s = String(desc || '');
    const cut = s.search(/[：:]/);
    return cut > 0 ? s.slice(0, cut).trim() : s.trim();
};

const files = fs.existsSync(rawDir)
    ? fs.readdirSync(rawDir).filter(f => /^\d+\.json$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b))
    : [];

if (!files.length) {
    console.error(`没有找到原始响应：${rawDir}`);
    process.exit(1);
}

/** env|mech → { env, mech, score, week, player, playerId, team, src } */
const best = new Map();
const seen = new Map();
let weeks = 0;
let skipped = 0;

// 增量模式：先把已有结果当作基线
const coveredWeeks = new Set();
if (MERGE && fs.existsSync(OUT)) {
    try {
        const prev = JSON.parse(fs.readFileSync(OUT, 'utf8'));
        for (const row of prev.list || []) {
            best.set(`${row.env}|${row.mech}`, { ...row, samples: row.samples || 0 });
            seen.set(`${row.env}|${row.mech}`, 0);
        }
        for (const w of prev.weekList || []) coveredWeeks.add(w);
        console.log(`基线：${best.size} 个组合，已覆盖 ${coveredWeeks.size} 周`);
    } catch (e) {
        console.warn(`已有结果读取失败（忽略）：${e.message}`);
    }
}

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
    weeks++;
    const isNewWeek = !coveredWeeks.has(week);
    coveredWeeks.add(week);
    const zones = data.warzone.area.zones;
    const byId = new Map(zones.map(z => [z.id, z]));
    const entropy = zones.find(z => z.name === '熵钟异数');
    const entropyBuffs = entropy?.buffs?.map(b => b.name) || [];
    const charEl = buildCharElementMap(zones, data.rankings);
    const envFlip = entropyEnvFlip(entropy, data.rankings, charEl);

    for (const row of data.rankings) {
        for (const entry of row.zones || []) {
            const meta = byId.get(entry.id);
            if (!meta) continue;
            const isEntropy = meta.name === '熵钟异数';
            const env = isEntropy
                ? (envNameOf(entry, entropy, entropyBuffs, envFlip) || meta.name)
                : meta.name;
            const mech = mechOf(meta.description);
            if (!env || !mech) continue;
            const key = `${env}|${mech}`;
            if (isNewWeek) seen.set(key, (seen.get(key) || 0) + 1);
            const prev = best.get(key);
            if (!prev || entry.score > prev.score) {
                best.set(key, {
                    env,
                    mech,
                    score: entry.score,
                    week,
                    player: row.player?.name || '',
                    playerId: row.player?.id || 0,
                    src: isEntropy ? 'entropy' : 'standalone',
                    team: (entry.characters || []).map(c => ({ id: c.id, name: c.frameName, grade: c.rank })),
                });
            }
        }
    }
}

const weekList = [...coveredWeeks].sort((a, b) => a - b);
const list = [...best.values()]
    .map(r => ({ ...r, samples: seen.get(`${r.env}|${r.mech}`) || 0 }))
    .sort((a, b) => b.score - a.score);

const payload = {
    generated: new Date().toISOString(),
    tier: 16,
    tierLabel: '传奇 (80-120)',
    weeks: weekList.length ? `${weekList[0]}–${weekList[weekList.length - 1]}` : '',
    weekCount: weekList.length,
    weekList,
    unit: '某玩家某周某区的单区分数',
    list,
};

fs.mkdirSync('public/data', { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(payload));
console.log(`覆盖 ${weeks} 周（跳过 ${skipped}），组合 ${list.length} 个 → ${OUT}`);
console.log(
    '前 5：\n' +
    list.slice(0, 5).map(r => `  ${r.env} | ${r.mech} | ${r.score.toLocaleString()} | 第${r.week}周 ${r.player}`).join('\n')
);
