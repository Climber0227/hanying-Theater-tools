// 历史分数的纯函数层（无副作用、无依赖，auth 与页面共用）
// 真实事故：登录时云端旧快照无条件覆盖本地 → 20 周记录只剩 3 周。

export const SCORE_KINDS = {
    wz: { storageKey: 'my_wz_scores', cloudKey: 'wz_scores', label: '战区', max: 20 },
    ppc: { storageKey: 'my_ppc_scores', cloudKey: 'ppc_scores', label: '幻痛', max: 20 }
};

export const MAX_KEEP = 120; // 本地最多保留周数（镜像库覆盖 488→最新周，约 120 周）；展示仍按 20 行，多的留作缓冲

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

// 区的身份：官方历史按 id 给，库街区同步按 name 给，两边都可能缺
function zoneKey(z) {
    if (!z || typeof z !== 'object') return '';
    if (z.id != null && z.id !== '') return `id:${z.id}`;
    return `name:${String(z.name || '').trim()}`;
}

function zoneCount(rec) {
    return Array.isArray(rec && rec.zones) ? rec.zones.length : 0;
}

// 同周两条记录的融合：区数更全的一条当骨架（官方历史三区 > 旧同步两区），
// 缺的阵容/机制/副区从另一条借，名次与总分一律以骨架为准（不同来源的分数不可混算）。
// ctx.roleId：当前账号的角色 id。同一周可能同时存在「本周库街区同步的真实分数」和
// 「镜像库里没进前100 的未上榜占位」，规则是：真实记录永远压过占位，占位不能抹掉分数。
// huaxu-history：api.huaxu.app 的个人历史接口（/servers/cn/players/{uid}/warzone，官方结算值）
// kuro-history：旧标记，保留兼容
const OFFICIAL_SOURCES = ['huaxu-history', 'kuro-history', 'rank-db'];

export function mergeRecord(a, b, ctx = {}) {
    if (!a) return b;
    if (!b) return a;
    // 0) 换号保护：两条都有 roleId 且不同 → 保留属于当前账号的那条
    const ownerA = a.roleId ? String(a.roleId) : '';
    const ownerB = b.roleId ? String(b.roleId) : '';
    if (ctx.roleId && ownerA && ownerB && ownerA !== ownerB) {
        const mine = String(ctx.roleId);
        if (ownerA === mine && ownerB !== mine) return a;
        if (ownerB === mine && ownerA !== mine) return b;
    }
    // 1) 结算锁定：locked 的那条（榜单库 / 已结算周）当骨架，快照只能补空，不能改分数
    if (!!a.locked !== !!b.locked) return a.locked ? a : b;
    // 骨架选择：真实记录 > 未上榜占位 > 区数更全 > 官方来源 > 更晚时间
    if (!!a.missing !== !!b.missing) return a.missing ? b : a;
    const officialA = OFFICIAL_SOURCES.includes(a.source);
    const officialB = OFFICIAL_SOURCES.includes(b.source);
    let base;
    if (zoneCount(a) !== zoneCount(b)) base = zoneCount(b) > zoneCount(a) ? b : a;
    else if (officialA !== officialB) base = officialB ? b : a;
    else base = toTime(b.timestamp) >= toTime(a.timestamp) ? b : a;
    const other = base === a ? b : a;
    const out = { ...other, ...base };
    // 「未上榜」只是占位标记：骨架是真实记录时要把占位标记丢掉
    if (!base.missing) delete out.missing;

    // 时间戳同时被用来显示「第N周 起止日期」，只能跟骨架走，不能取两者较晚的那个
    out.timestamp = base.timestamp || other.timestamp;
    out.source = base.source || other.source;
    for (const field of ['diff', 'groupName', 'groupLevel', 'total', 'totalRank', 'totalDiff', 'challengeTimes', 'zones', 'bosses']) {
        if (out[field] == null || out[field] === '') out[field] = other[field];
    }

    if (zoneCount(base) > 0 && zoneCount(other) > 0) {
        const otherZones = new Map(other.zones.map(z => [zoneKey(z), z]));
        out.zones = base.zones.map(z => {
            const peer = otherZones.get(zoneKey(z));
            if (!peer) return z;
            const merged = { ...peer, ...z };
            // 阵容/机制/副区：骨架没有时才借用；名次不能借（不同来源的分数不同，名次会错位）
            if (!z.teamRank) delete merged.teamRank;
            if (!Array.isArray(z.team) || z.team.length === 0) merged.team = peer.team;
            if (!z.subZones || z.subZones.length === 0) merged.subZones = peer.subZones;
            if (!z.monster) merged.monster = peer.monster;
            if (!z.mech) merged.mech = peer.mech;
            return merged;
        });
    }
    return out;
}

// 清洗：丢掉没有 week / 结构坏掉的条目，week 统一成字符串，同周融合，按周降序
export function normalizeScores(list, ctx = {}) {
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
        const pick = toTime(item.timestamp) > toTime(prev.timestamp) ? [prev, item] : [item, prev];
        seen.set(week, mergeRecord(pick[0], pick[1], ctx));
    }
    const out = [];
    seen.forEach(v => out.push(v));
    out.sort((a, b) => Number(b.week) - Number(a.week));
    return out;
}

// 按周合并：本地有的周一律保留，云端独有的周补进来，同周取更新的那条
export function mergeScores(local, cloud, ctx = {}) {
    return normalizeScores([...(Array.isArray(local) ? local : []), ...(Array.isArray(cloud) ? cloud : [])], ctx);
}

// 周数是否变多（用于决定"本地更全、需要回传云端"）
export function weekCount(list) {
    return Array.isArray(list) ? normalizeScores(list).length : 0;
}