// 历史分数的纯函数层（无副作用、无依赖，auth 与页面共用）
// 真实事故：登录时云端旧快照无条件覆盖本地 → 20 周记录只剩 3 周。

export const SCORE_KINDS = {
    wz: { storageKey: 'my_wz_scores', cloudKey: 'wz_scores', label: '战区', max: 20 },
    ppc: { storageKey: 'my_ppc_scores', cloudKey: 'ppc_scores', label: '幻痛', max: 20 }
};

export const MAX_KEEP = 100; // 本地最多保留周数（与官方历史保留量对齐）；展示仍按 20，多的留作缓冲

export function toWeek(v) {
    const n = Number(v);
    return Number.isFinite(n) ? String(n) : String(v == null ? '' : v).trim();
}

function toTime(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

// 条目完整性：同周冲突时挑信息更全的一条
export function richness(rec) {
    if (!rec || typeof rec !== 'object') return -1;
    let n = 0;
    if (Array.isArray(rec.zones)) n += rec.zones.length * 10;
    if (Array.isArray(rec.bosses)) n += rec.bosses.length * 10;
    if (rec.total != null) n += 5;
    if (rec.totalRank != null) n += 3;
    if (rec.zones && rec.zones.some(z => z && z.teamRank)) n += 4;
    if (rec.groupName) n += 2;
    if (rec.timestamp) n += 1;
    return n;
}

// 清洗：丢掉没有 week / 结构坏掉的条目，week 统一成字符串，按周降序
export function normalizeScores(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Map();
    for (const rec of list) {
        if (!rec || typeof rec !== 'object') continue;
        const week = toWeek(rec.week);
        if (!week || week === 'undefined' || week === 'null') continue;
        if (!Array.isArray(rec.zones) && !Array.isArray(rec.bosses)) continue;
        const item = { ...rec, week };
        const prev = seen.get(week);
        if (!prev) {
            seen.set(week, item);
            continue;
        }
        const a = toTime(prev.timestamp);
        const b = toTime(item.timestamp);
        seen.set(week, b > a ? item : a > b ? prev : (richness(item) > richness(prev) ? item : prev));
    }
    const out = [];
    seen.forEach(v => out.push(v));
    out.sort((a, b) => Number(b.week) - Number(a.week));
    return out;
}

// 按周合并：本地有的周一律保留，云端独有的周补进来，同周取更新的那条
export function mergeScores(local, cloud) {
    return normalizeScores([...(Array.isArray(local) ? local : []), ...(Array.isArray(cloud) ? cloud : [])]);
}

// 周数是否变多（用于决定"本地更全、需要回传云端"）
export function weekCount(list) {
    return Array.isArray(list) ? normalizeScores(list).length : 0;
}