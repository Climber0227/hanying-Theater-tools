// 用官方历史接口重建「我的战区」历史记录
// 背景：云端 user_data 只有当前行，一旦被旧快照覆盖就再也拿不回来；
// 但 /servers/cn/players/{id}/warzone 会返回该角色最近 ~100 周的完整战绩（含阵容），
// 所以只要有 roleId，任何用户的历史都能重建，不依赖本地残留。
import { DIFFICULTY_OPTIONS } from './config.js';
import { loadPlayerWarzoneHistory } from './client.js';
import { isWeekSettled } from '../utils/weekWindow.js';
import { readScores, writeScores } from './scoreStore.js';
import { toWeek } from '../utils/scores.js';

const RANK_TO_GRADE = { 1: 'B', 2: 'A', 3: 'S', 4: 'SS', 5: 'SSS', 6: 'SSS+' };

// 机制/怪物标签（与 MinePage 的 extractZoneTags 保持一致；历史接口直接给 description，不用再补）
function zoneTags(zone) {
    const desc = (zone && zone.description) || '';
    const mech = desc.split('：')[0].split(':')[0];
    const monster = mech === '困兽犹斗' ? '单怪' : mech === '祸不单行' ? '双怪' : mech ? '群怪' : '';
    const subZones = ((zone && zone.buffs) || []).map(b => b.name).filter(n => n && n !== zone.name);
    return { mech, monster, subZones };
}

function difficultyMeta(challenge) {
    const value = String(challenge == null ? '' : challenge);
    const opt = DIFFICULTY_OPTIONS.find(o => o.value === value);
    if (!opt) return { diff: value, groupName: '', groupLevel: '' };
    const m = opt.label.match(/^(.+?)\s*\((.+)\)$/);
    const grade = m ? m[1].trim() : opt.label;
    const range = m ? m[2].replace('-', ' - ') : '';
    // 与库街区同步写入的格式对齐：传奇小队 / 80 - 120
    return { diff: value, groupName: grade ? `${grade}小队` : '', groupLevel: range };
}

function mapCharacters(chars) {
    return (chars || []).map(c => ({
        id: c.id,
        name: c.characterName || '',
        characterName: c.characterName || '',
        frameName: c.frameName || '',
        grade: RANK_TO_GRADE[c.rank] || '',
        rank: c.rank,
        bp: c.bp || 0,
        icon: c.icon || '',
        cubName: c.cubName || '',
        cubIcon: c.cubIcon || ''
    }));
}

// 官方历史条目 → my_wz_scores 记录；结构坏掉的周直接跳过
export function buildWzRecords(history, playerId) {
    const list = (history && history.rankings) || [];
    const out = [];
    for (const entry of list) {
        const wz = entry && entry.warzone;
        const rank = entry && entry.rank;
        if (!wz || !rank) continue;
        const week = toWeek(wz.activity);
        if (!week) continue;
        // rank.player.id 可能是同名的另一个人（接口按角色查时不会），保险起见校验一次
        if (playerId && rank.player && rank.player.id != null && String(rank.player.id) !== String(playerId)) continue;
        const meta = difficultyMeta(wz.challenge);
        const zoneMeta = new Map(((wz.area && wz.area.zones) || []).map(z => [String(z.id), z]));
        const zones = (rank.zones || []).map((z, i) => {
            const full = zoneMeta.get(String(z.id)) || {};
            const tags = zoneTags(full);
            return {
                name: full.name || `区${i + 1}`,
                score: z.score || 0,
                team: mapCharacters(z.characters),
                times: 0,
                ...tags
            };
        });
        if (zones.length === 0) continue;
        const total = rank.score != null ? rank.score : zones.reduce((a, z) => a + z.score, 0);
        out.push({
            week,
            diff: meta.diff,
            groupName: meta.groupName,
            groupLevel: meta.groupLevel,
            challengeTimes: 0,
            zones,
            total,
            totalRank: rank.rank > 0 ? rank.rank : 0,
            totalDiff: 0,
            timestamp: Date.parse(wz.end) || Date.parse(wz.start) || 0,
            source: 'huaxu-history',
            locked: isWeekSettled(wz.activity),
            roleId: String(playerId)
        });
    }
    return out.sort((a, b) => Number(b.week) - Number(a.week));
}

// 补齐空字段：官方历史里有完整阵容，本地记录没有时用它填上（不动用户自己的分数与排名）
function fillMissing(local, rebuilt) {
    const merged = { ...local };
    if (!Array.isArray(local.zones) || local.zones.length === 0) merged.zones = rebuilt.zones;
    else {
        merged.zones = local.zones.map((z, i) => {
            const r = rebuilt.zones.find(x => x.name === z.name) || rebuilt.zones[i];
            if (!r) return z;
            const zone = { ...z };
            if (!Array.isArray(zone.team) || zone.team.length === 0) zone.team = r.team;
            if (!zone.monster && r.monster) zone.monster = r.monster;
            if (!zone.mech && r.mech) zone.mech = r.mech;
            if (!Array.isArray(zone.subZones) && Array.isArray(r.subZones)) zone.subZones = r.subZones;
            return zone;
        });
    }
    if (!local.diff) merged.diff = rebuilt.diff;
    if (!local.groupName) merged.groupName = rebuilt.groupName;
    if (!local.groupLevel) merged.groupLevel = rebuilt.groupLevel;
    if (!local.totalRank) merged.totalRank = rebuilt.totalRank;
    return merged;
}

// 重建 + 合并 + 回传云端。返回 { added, filled, total }
export async function rebuildWzHistory(playerId, { signal } = {}) {
    if (!playerId) return { added: 0, filled: 0, total: 0 };
    const history = await loadPlayerWarzoneHistory(playerId, { signal });
    const rebuilt = buildWzRecords(history, playerId);
    if (rebuilt.length === 0) return { added: 0, filled: 0, total: 0 };

    const local = readScores('wz');
    const localByWeek = new Map(local.map(s => [String(s.week), s]));
    const next = [];
    let added = 0;
    let filled = 0;
    for (const rec of rebuilt) {
        const cur = localByWeek.get(rec.week);
        if (!cur) {
            next.push(rec);
            added++;
            continue;
        }
        const hasTeam = (cur.zones || []).some(z => (z.team || []).length > 0);
        const missing = !hasTeam || !cur.diff || (cur.zones || []).some(z => !z.monster);
        if (missing) {
            // 保留本地 timestamp，合并时它才会胜出（官方历史的时间戳更旧）
            next.push(fillMissing(cur, rec));
            filled++;
        }
    }
    if (next.length === 0) return { added: 0, filled: 0, total: local.length };
    const all = writeScores('wz', next);
    return { added, filled, total: all.length };
}
