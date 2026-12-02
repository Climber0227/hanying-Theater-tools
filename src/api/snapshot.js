// 每周快照上传：库街区同步是官方数据，能把榜外玩家的分数也存下来
// 口径：同一周反复同步会不断更新，直到该周结算（服务端 week_finish 已过 → locked）
import { auth } from './auth.js';
import { weekWindow } from '../utils/weekWindow.js';

const API = '/api/wz-scores';

function isLocal() {
    const h = window.location.hostname;
    return h === 'localhost' || h === '127.0.0.1';
}

// 把一条「我的」记录推给服务端快照表；失败静默（本地/云端记录已经写过了）
export async function pushWeekSnapshot(rec, roleName) {
    if (isLocal() || !rec || !rec.week) return null;
    const uid = rec.roleId ? String(rec.roleId) : '';
    if (!/^\d{4,12}$/.test(uid)) return null;
    const token = auth.getToken ? auth.getToken() : localStorage.getItem('huaxu_auth_token');
    if (!token) return null;
    const win = weekWindow(rec.week);
    const zones = (rec.zones || []).map(z => ({
        id: z.id || null,
        name: z.name,
        mech: z.mech || '',
        monster: z.monster || '',
        subZones: z.subZones || [],
        score: z.score || 0,
        team: (z.team || []).slice(0, 3),
        teamRank: z.teamRank || null
    }));
    try {
        const r = await fetch(`${API}?action=ingest`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
            body: JSON.stringify({
                uid,
                week: Number(rec.week),
                difficulty: Number(rec.diff) || 16,
                roleName: roleName || '',
                total: rec.total || 0,
                zones,
                start: win ? new Date(win.start).toISOString() : null,
                finish: win ? new Date(win.finish).toISOString() : null
            })
        });
        if (!r.ok) return null;
        const j = await r.json();
        return (j && j.data) || null;
    } catch {
        return null;
    }
}

// 拉服务端快照（目前只给排查/后续合并用）
export async function loadWeekSnapshots(uid, from = 488, to = 700) {
    if (isLocal() || !uid) return [];
    try {
        const r = await fetch(`${API}?uid=${encodeURIComponent(uid)}&from=${from}&to=${to}`);
        if (!r.ok) return [];
        const j = await r.json();
        return (j && j.data && j.data.weeks) || [];
    } catch {
        return [];
    }
}
