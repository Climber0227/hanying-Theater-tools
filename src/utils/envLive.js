/**
 * 用「当前正在看的这一周」的实时榜单，补上静态数据文件还没来得及更新的一周。
 *
 * 背景：环境统计 / 最高分统计 / 膨胀曲线的数据是仓库里的静态 JSON，
 * 由 GitHub Actions 每周重建（`scripts/build-wz-*.mjs`）。周一切榜之后、
 * 工作流跑完之前（甚至它漏跑的时候），弹窗里就还是旧的一周。
 * 这三个弹窗都在排行榜页里，而那页本来就拿着当周的实时 zones + rankings，
 * 所以这里直接用同一份实时数据算出「这一周」的计数 / 最高分 / 曲线点，
 * 和静态数据合并后展示——不需要等下一次部署。
 *
 * 口径与 scripts/build-wz-mech-weeks.mjs、build-wz-zone-best.mjs、build-wz-env-curve.mjs 一致：
 *   - 计数单元 = 一条环境（buff）+ 该区机制；熵钟异数拆成两条，本身不计
 *   - 最高分 = 该环境在该周的单区最高分
 *   - 曲线点 max / avg / top10 / n 同 build-wz-env-curve.mjs
 *
 * 注意：静态构建里还有一步「按阵容属性纠正买钟子区下标」（scripts/lib/entropy-env.mjs），
 * 这里没有复刻——历史上 112 周里只有 1 周命中，且那次静态数据重建后会自动对齐。
 */

/** 区机制 = description 冒号前的部分 */
export function mechOf(description) {
    const s = String(description || '');
    return (s.split('：')[0].split(':')[0] || '').trim() || '(无机制)';
}

/** 区的环境条目名；熵钟异数按 environment 下标取 buffs */
function envNameOf(zone, environment) {
    const buffs = (zone.buffs || []).map(b => (typeof b === 'string' ? b : (b && b.name) || '')).filter(Boolean);
    if (!buffs.length) return zone.name;
    if (zone.name !== '熵钟异数') return zone.name;
    return buffs[environment === 1 ? 1 : 0] || zone.name;
}

function teamOf(entry) {
    return (entry.characters || []).slice(0, 3).map(c => ({ id: c.id, name: c.name, grade: c.grade }));
}

/** 从一期的实时 zones + rankings 算出这周的全部统计 */
export function buildLiveWeek({ week, zones, rankings }) {
    const wk = Number(week);
    if (!Number.isFinite(wk) || wk <= 0) return null;
    if (!Array.isArray(zones) || !zones.length || !Array.isArray(rankings) || !rankings.length) return null;

    const zoneById = new Map();
    zones.forEach((z, i) => { zoneById.set(String(z.id ?? i), z); });

    const units = [];
    for (const zone of zones) {
        const mech = mechOf(zone.description);
        const buffs = (zone.buffs || []).map(b => (typeof b === 'string' ? b : (b && b.name) || '')).filter(Boolean);
        const names = buffs.length ? buffs : [zone.name];
        for (const name of names) {
            units.push({ n: name, m: mech, z: zone.name, src: zone.name === '熵钟异数' ? 'entropy' : 'standalone' });
        }
    }

    /** key → { scores: number[] } */
    const bucket = new Map();

    for (const entry of rankings) {
        const player = entry && entry.player;
        if (!player) continue;
        const zoneEntries = entry.zones || [];
        zoneEntries.forEach((zd, idx) => {
            const score = Number(zd && zd.score) || 0;
            if (!score) return;
            const zone = zoneById.get(String(zd.id)) || zones[idx];
            if (!zone) return;
            const key = `${envNameOf(zone, zd.environment)}|${mechOf(zone.description)}`;
            let row = bucket.get(key);
            if (!row) { row = { scores: [], best: null }; bucket.set(key, row); }
            row.scores.push(score);
            if (!row.best || score > row.best.score) {
                row.best = { score, player: player.name, playerId: player.id, team: teamOf(zd) };
            }
        });
    }

    const best = {};
    const curve = {};
    for (const [key, row] of bucket) {
        const nums = row.scores.slice().sort((a, b) => b - a);
        if (!nums.length || !row.best) continue;
        const top10 = nums.slice(0, 10);
        const sum = nums.reduce((a, b) => a + b, 0);
        best[key] = {
            score: nums[0],
            week: wk,
            player: row.best.player,
            playerId: row.best.playerId,
            team: row.best.team,
        };
        curve[key] = {
            w: wk,
            max: nums[0],
            avg: Math.round(sum / nums.length),
            top10: Math.round(top10.reduce((a, b) => a + b, 0) / top10.length),
            n: nums.length,
            player: row.best.player,
            playerId: row.best.playerId,
            team: row.best.team,
        };
    }

    return { week: wk, units, best, curve };
}

/** 把实时周补进 wz-mech-weeks.json 的 payload */
export function mergeMechWeeks(payload, live) {
    if (!payload || !Array.isArray(payload.weeks) || !live || !live.units.length) return payload;
    const exist = new Set(payload.weeks.map(w => Number(w.w)));
    if (exist.has(live.week)) return payload;
    const weeks = payload.weeks.concat([{ w: live.week, z: live.units }]).sort((a, b) => a.w - b.w);
    return {
        ...payload,
        weeks,
        from: weeks[0].w,
        to: weeks[weeks.length - 1].w,
        live: true,
    };
}

/** 把实时周补进 wz-zone-best.json 的 payload（同 key 取更高分） */
export function mergeBestScores(payload, live) {
    if (!payload || !Array.isArray(payload.list) || !live) return payload;
    const byKey = new Map(payload.list.map(r => [`${r.env}|${r.mech}`, { ...r }]));
    let changed = false;
    for (const [key, row] of Object.entries(live.best || {})) {
        const [env, mech] = key.split('|');
        const cur = byKey.get(key);
        if (!cur) {
            byKey.set(key, { env, mech, score: row.score, week: row.week, player: row.player, playerId: row.playerId, team: row.team, src: 'entropy' , samples: 1 });
            changed = true;
        } else if (row.score > cur.score) {
            byKey.set(key, { ...cur, score: row.score, week: row.week, player: row.player, playerId: row.playerId, team: row.team });
            changed = true;
        }
    }
    const weekList = [...new Set([...(payload.weekList || []), live.week])].sort((a, b) => a - b);
    // 分数没被刷新也要把周次记进覆盖范围，否则副标题会停在旧的一周
    if (!changed && weekList.length === (payload.weekList || []).length) return payload;
    return {
        ...payload,
        list: [...byKey.values()],
        weeks: `${weekList[0]}–${weekList[weekList.length - 1]}`,
        weekCount: weekList.length,
        weekList,
        live: true,
    };
}

/** 把实时周补进 wz-env-curve.json 的 payload */
export function mergeCurve(payload, live) {
    if (!payload || !payload.series || !live) return payload;
    let changed = false;
    const series = { ...payload.series };
    for (const [key, point] of Object.entries(live.curve || {})) {
        const list = series[key];
        if (!list || !list.length) {
            series[key] = [point];
            changed = true;
            continue;
        }
        if (list.some(p => Number(p.w) === point.w)) continue;
        series[key] = list.concat([point]).sort((a, b) => a.w - b.w);
        changed = true;
    }
    if (!changed) return payload;
    const weekList = [...new Set([...(payload.weekList || []), live.week])].sort((a, b) => a - b);
    return {
        ...payload,
        series,
        weeks: `${weekList[0]}–${weekList[weekList.length - 1]}`,
        weekList,
        live: true,
    };
}
