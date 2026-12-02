// 「我的」历史排行榜核对：读我们自己的榜单镜像库（/api/wz-ranks），
// 不再每次点一下就回头请求源站 —— 源站一周只被抓一轮（scripts/wz_ranks_fetch.mjs）。
//
// 返回给页面的是「可直接合并进 my_wz_scores 的记录」：
//   · 库里有该玩家该周 → 带分数、同阵容名次、全榜名次、阵容
//   · 库里有该周但该玩家没上榜 → missing 标记（渲染成「该周未上榜」）
import { DIFFICULTY_OPTIONS } from './config.js';
import { readScores, writeScores } from './scoreStore.js';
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

    const next = [];
    let added = 0;
    let updated = 0;
    for (const entry of weeks) {
        const finish = finishByWeek.get(String(entry.week)) || 0;
        const rec = toRecord(entry, finish, roleId);
        const cur = localByWeek.get(rec.week);
        next.push(rec);
        if (!cur) added++;
        else updated++;
    }

    // 库里有该周（已抓过）但该玩家没上榜 → 记一笔「未上榜」，页面才知道这一周确实没进榜
    // 但「本周用自己的分数同步过」的周不能被抹成占位：只要本地这条属于本账号（或没记 roleId），就保留真实分数
    let missing = 0;
    for (const cov of coverage) {
        const week = String(cov.week);
        const localRec = localByWeek.get(week);
        if (localRec && (!localRec.roleId || String(localRec.roleId) === String(roleId))) continue;
        if (weeks.some(w => String(w.week) === week)) continue;
        next.push(toMissingRecord(cov.week, cov.finish ? Date.parse(cov.finish) : 0, roleId));
        missing++;
    }

    const all = next.length ? writeScores('wz', next, { roleId }) : local;
    // weeks = 本地保留周数；mirrorWeeks = 镜像库覆盖的周数（页面上报「库里共 N 周」用这个）
    const real = (all || []).filter(s => !s.missing && (s.total || 0) > 0).length;
    return { checked: weeks.length + missing, added, updated, missing, weeks: all.length, mirrorWeeks: coverage.length, real };
}
