// 「我的」历史排行榜核对：读我们自己的榜单镜像库（/api/wz-ranks），
// 不再每次点一下就回头请求源站 —— 源站一周只被抓一轮（scripts/wz_ranks_fetch.mjs）。
//
// 返回给页面的是「可直接合并进 my_wz_scores 的记录」：
//   · 库里有该玩家该周 → 带分数、同阵容名次、全榜名次、阵容
//   · 库里有该周但该玩家没上榜 → missing 标记（渲染成「该周未上榜」）
import { DIFFICULTY_OPTIONS } from './config.js';
import { readScores, writeScores } from './scoreStore.js';
import { loadWeekSnapshots } from './snapshot.js';
import { toWeek } from '../utils/scores.js';

const API = '/api/wz-ranks';
const RANK_TO_GRADE = { 1: 'B', 2: 'A', 3: 'S', 4: 'SS', 5: 'SSS', 6: 'SSS+' };

function difficultyMeta(challenge) {
    const value = String(challenge == null ? '' : challenge);
    const opt = DIFFICULTY_OPTIONS.find(o => o.value === value);
    if (!opt) return { diff: value, groupName: '', groupLevel: '' };
    const m = opt.label.match(/^(.+?)\s*\((.+)\)$/);
    const grade = m ? m[1].trim() : opt.label;
    const range = m ? m[2].replace('-', ' - ') : '';
    return { diff: value, groupName: grade ? `${grade}小队` : '', groupLevel: range };
}

function mapTeam(chars) {
    return (chars || []).map(c => ({
        id: c.id,
        name: c.characterName || '',
        characterName: c.characterName || '',
        frameName: c.frameName || '',
        grade: RANK_TO_GRADE[c.rank] || c.grade || '',
        rank: c.rank,
        bp: 0,
        icon: ''
    }));
}

function toRecord(entry, finish, roleId) {
    const meta = difficultyMeta(entry.difficulty);
    const zones = (entry.zones || []).map(z => ({
        id: z.id,
        name: z.name || '',
        score: z.score || 0,
        team: mapTeam(z.chars),
        times: 0,
        mech: z.mech || '',
        monster: z.monster || '',
        subZones: [],
        teamRank: z.rank && z.rank.rank > 0 ? { rank: z.rank.rank, total: z.rank.total } : undefined
    }));
    return {
        week: toWeek(entry.week),
        diff: meta.diff,
        groupName: meta.groupName,
        groupLevel: meta.groupLevel,
        challengeTimes: 0,
        zones,
        total: entry.total || 0,
        totalRank: entry.rank > 0 ? entry.rank : 0,
        totalDiff: 0,
        timestamp: finish || 0,
        source: 'rank-db',
        locked: true, // 榜单库是结算值，快照不能覆盖
        roleId: roleId ? String(roleId) : undefined
    };
}

function toMissingRecord(week, finish, roleId) {
    return {
        week: toWeek(week),
        diff: '',
        groupName: '',
        groupLevel: '',
        zones: [],
        total: null,
        totalRank: 0,
        totalDiff: 0,
        timestamp: finish || 0,
        missing: true,
        source: 'rank-db',
        roleId: roleId ? String(roleId) : undefined
    };
}

// 服务端每日快照（wz_player_weeks）→ 记录：最新周 / 镜像库还没抓到的周用它兜底
function fromSnapshot(snap, roleId) {
    const meta = difficultyMeta(snap.difficulty);
    const zones = (snap.zones || []).map(z => ({
        name: z.name || '',
        score: z.score || 0,
        team: z.team || [],
        subZones: z.subZones || [],
        times: z.times || 0,
        teamRank: 0,
        teamTotal: 0
    }));
    const finish = snap.week_finish ? Date.parse(snap.week_finish) : 0;
    return {
        week: toWeek(snap.week),
        diff: meta.diff,
        groupName: meta.groupName,
        groupLevel: meta.groupLevel,
        zones,
        total: Number(snap.total) || zones.reduce((a, z) => a + z.score, 0),
        totalRank: 0,
        totalDiff: 0,
        challengeTimes: 0,
        timestamp: finish || (snap.updated_at ? Date.parse(snap.updated_at) : 0) || 0,
        source: 'kuro-snapshot',
        locked: !!snap.locked, // 服务端按 week_finish 判定：结算后锁定，不再被覆盖
        roleId: roleId ? String(roleId) : undefined
    };
}

async function request(query, timeout = 20000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
        const res = await fetch(`${API}?${query}`, { signal: ctrl.signal });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json) {
            const code = json && json.error;
            if (code === 'table_missing') throw new Error('榜单库未初始化');
            throw new Error((json && json.error) || `HTTP ${res.status}`);
        }
        return json.data || {};
    } finally {
        clearTimeout(timer);
    }
}

// 库里的覆盖范围（哪些周、哪些段位已经抓过）
export async function loadRankCoverage() {
    const data = await request('coverage=1');
    return data.coverage || [];
}

// 核对并合并：返回 { checked, added, updated, missing, weeks }
export async function syncHistoryRanks(roleId) {
    if (!roleId) return { checked: 0, added: 0, updated: 0, missing: 0, weeks: 0 };
    const data = await request(`playerId=${encodeURIComponent(String(roleId))}`);
    const weeks = data.weeks || [];
    const coverage = data.coverage || [];
    const finishByWeek = new Map(coverage.map(c => [String(c.week), c.finish ? Date.parse(c.finish) : 0]));

    const local = readScores('wz');
    const localByWeek = new Map(local.map(s => [String(s.week), s]));

    // 库里一个有该玩家的周都没有：多半是 roleId 没对上（没绑定库街区时传的是账号 id），
    // 这种情况不写「未上榜」占位，免得把整张表刷成未上榜
    if (weeks.length === 0) {
        return { checked: 0, added: 0, updated: 0, missing: 0, weeks: local.length, noRole: true };
    }

    // 合并规则（2026-12-03 按用户定义重写）：
    //   · 镜像库（我们自己的榜单库，488–上周已固化）× 站点自己的每周记录（库街区同步的实时分数）
    //   · 库里有这一周这一玩家 → 用库（分数 / 总分 / 同阵容名次 / 全榜名次 / 阵容都以库里为准）
    //   · 库里没有（该段位前 100 没他）但站点自己存了分数 → 用站点记录兜底，标 dbMiss 表示「库未上榜」
    //   · 两边都没有 → 未上榜占位
    //   · 最新周（库里还没抓）以及未来周 → 原样保留站点记录
    // 段内分数只增不减（每周从周一累到周日结算），所以「同周同区取大者」是安全的：
    //   · 镜像库（huaxu 结算后的榜）= 该周终值
    //   · 服务端快照（库街区每日 18:30）= 可能更早的中途值，也可能比镜像库更贴近真实（榜外看不到）
    // 取大者之后：镜像库没有名次的周，名次仍然是空；快照没有的区，保留镜像库的阵容/机制。
    function overlayZones(base, donor) {
        if (!donor || !(donor.zones || []).length) return base;
        const donorByName = new Map((donor.zones || []).map(z => [String(z.name || ''), z]));
        let changed = false;
        const zones = (base.zones || []).map(z => {
            const other = donorByName.get(String(z.name || ''));
            if (!other) return z;
            donorByName.delete(String(z.name || ''));
            if ((other.score || 0) > (z.score || 0)) {
                changed = true;
                return { ...z, score: other.score, scoreSource: 'snapshot' };
            }
            return z;
        });
        // 只在 donor 里出现的区（例如快照三区、镜像库两区）补进来，别把区弄丢
        donorByName.forEach(o => {
            changed = true;
            zones.push({
                id: o.id,
                name: o.name || '',
                mech: o.mech || '',
                monster: o.monster || '',
                score: o.score || 0,
                team: o.team || [],
                subZones: o.subZones || [],
                times: o.times || 0,
                teamRank: 0,
                teamTotal: 0,
                scoreSource: 'snapshot'
            });
        });
        if (!changed) return base;
        const sum = zones.reduce((a, z) => a + (z.score || 0), 0);
        return { ...base, zones, total: Math.max(base.total || 0, sum) };
    }

    const dbByWeek = new Map(weeks.map(w => [String(w.week), w]));
    const covByWeek = new Map(coverage.map(c => [String(c.week), c]));
    const owned = rec => rec && (!rec.roleId || String(rec.roleId) === String(roleId));

    // 服务端每日快照：先取回来，覆盖到的周也参与比对（取大者），未覆盖的周（本周）直接当数据源
    let snapByWeek = new Map();
    try {
        const snapshots = await loadWeekSnapshots(roleId, 488, 700);
        snapByWeek = new Map((snapshots || []).map(s => [String(s.week), s]));
    } catch { /* 快照表未建/不可用时静默跳过 */ }

    const next = [];
    let added = 0;
    let updated = 0;
    let missing = 0;
    let fallback = 0;
    let snapshotWeeks = 0;

    for (const cov of coverage) {
        const week = String(cov.week);
        const finish = cov.finish ? Date.parse(cov.finish) : 0;
        const entry = dbByWeek.get(week);
        const localRec = localByWeek.get(week);
        const snap = snapByWeek.get(week);

        if (entry) {
            let rec = toRecord(entry, finish || (localRec && localRec.timestamp) || 0, roleId);
            if (snap) {
                const merged = overlayZones(rec, fromSnapshot(snap, roleId));
                if (merged !== rec) { rec = merged; snapshotWeeks++; }
            }
            next.push(rec);
            if (localRec) updated++; else added++;
            dbByWeek.delete(week);
            continue;
        }
        // 镜像库没有这个号（该段位前 100 没他）→ 快照说了算，快照也没有再用站点自己的记录
        if (snap) {
            let rec = fromSnapshot(snap, roleId);
            if (owned(localRec)) rec = overlayZones(rec, localRec);
            rec.dbMiss = true;
            rec.totalRank = 0;
            rec.totalDiff = 0;
            next.push(rec);
            snapshotWeeks++;
            fallback++;
            continue;
        }
        if (owned(localRec) && (localRec.total || 0) > 0) {
            // 库里没这个号 → 站点记录兜底；名次归零，表格显示「未进前100」
            next.push({ ...localRec, totalRank: 0, totalDiff: 0, dbMiss: true, timestamp: localRec.timestamp || finish });
            fallback++;
            continue;
        }
        next.push(toMissingRecord(cov.week, finish, roleId));
        missing++;
    }

    // 库里有、但 coverage 之外的周（理论上不会出现，防御）
    for (const [, entry] of dbByWeek) {
        next.push(toRecord(entry, 0, roleId));
        added++;
    }

    const inCov = w => covByWeek.has(String(w));
    for (const rec of local) {
        if (inCov(rec.week)) continue;
        if (!owned(rec)) continue;      // 别的号的记录不保留
        next.push(rec);
    }

    // 镜像库完全没覆盖的周（本周 599 及将来新周）：用快照补上
    snapByWeek.forEach((snap, week) => {
        if (covByWeek.has(week)) return;
        const rec = fromSnapshot(snap, roleId);
        const localRec = localByWeek.get(week);
        next.push(owned(localRec) ? overlayZones(rec, localRec) : rec);
        snapshotWeeks++;
    });

    const all = next.length ? writeScores('wz', next, { roleId }) : local;
    // weeks = 本地保留周数；mirrorWeeks = 镜像库覆盖周数；real = 真正有分数的周数
    const real = (all || []).filter(s => !s.missing && (s.total || 0) > 0).length;
    return { checked: coverage.length, added, updated, missing, fallback, snapshotWeeks, weeks: all.length, mirrorWeeks: coverage.length, real };
}
