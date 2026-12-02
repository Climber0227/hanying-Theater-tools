// Vercel Serverless Function: 服务端批量拉库街区分数（定时任务用）
//
// 为什么放在服务端：kuro_token 只存在 user_data 里，不能下发给外部脚本；
// 而且库街区接口没有 Cloudflare 拦截，Vercel 出口能直连（huaxu 才需要走浏览器/GH Actions）。
//
// POST /api/wz-cron?action=sync
//   header: x-wz-token: <WZ_INGEST_TOKEN>
//   body: { limit?: 3, offset?: 0 }
//   → { status:'success', data:{ total, offset, next, ok, skip, fail, results:[...] } }
//   单次只处理 limit 个玩家（Hobby 计划函数 10s 上限），调用方循环直到 next == total
//
// GET  /api/wz-cron?action=peek&uid=46126488
//   → 只读探测：这个 uid 现在能不能拉到库街区数据（不写库，返回区名/分数/总分）
//   header: x-wz-token

const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
const supabaseKey = (process.env.SUPABASE_SERVICE_KEY || '').replace(/[\r\n\s]/g, '');
const supabase = createClient(supabaseUrl, supabaseKey);

const INGEST_TOKEN = (process.env.WZ_INGEST_TOKEN || 'huaxu-wz-mirror-2026').trim();
const KURO_BASE = 'https://api.kurobbs.com';

// 周窗口（与 src/utils/weekWindow.js 一致）：599 周 = 11-29T21:00Z 开 → 12-06T10:00Z 关
const BASE_WEEK = 599;
const BASE_START = Date.parse('2026-11-29T21:00:00Z');
const BASE_FINISH = Date.parse('2026-12-06T10:00:00Z');
const WEEK_MS = 7 * 24 * 3600 * 1000;

function weekWindow(week) {
    const delta = (week - BASE_WEEK) * WEEK_MS;
    return { start: BASE_START + delta, finish: BASE_FINISH + delta };
}
function weekOfNow(now = Date.now()) {
    return BASE_WEEK + Math.floor((now - BASE_START) / WEEK_MS);
}

function json(res, code, body, cache) {
    res.statusCode = code;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', cache || 'no-store');
    res.end(JSON.stringify(body));
}

function randomString(n) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let s = '';
    for (let i = 0; i < n; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
}

async function kuroPost(path, token, data, timeout = 8000) {
    const body = Object.entries(data || {})
        .filter(([, v]) => v != null)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
        const resp = await fetch(`${KURO_BASE}${path}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                'source': 'h5',
                'devcode': randomString(32),
                'token': token,
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36'
            },
            body,
            signal: ctrl.signal
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return await resp.json().catch(() => null);
    } finally {
        clearTimeout(timer);
    }
}

async function kuroGame(path, token, roleId, serverId, timeout) {
    const result = await kuroPost(path, token, { serverId, roleId }, timeout);
    const code = result && result.code;
    if (code !== 0 && code !== 200) {
        throw new Error(`kuro ${path}: ${(result && (result.msg || result.message)) || 'error'}`);
    }
    return (result && result.data) || {};
}

// 段位文本 → 难度值（与 src/api/config.js 的 DIFFICULTY_OPTIONS 一一对应）
const TIER_TABLE = [
    ['传奇', '80', '16'],
    ['英雄', '80', '15'],
    ['领袖', '80', '14'], ['领袖', '55', '13'],
    ['尖兵', '80', '12'], ['尖兵', '55', '11'], ['尖兵', '1', '10'],
    ['先锋', '80', '9'], ['先锋', '55', '8'], ['先锋', '1', '7'],
    ['侦察', '80', '6'], ['侦察', '55', '5'], ['侦察', '1', '4'],
    ['预备', '80', '3'], ['预备', '55', '2'], ['预备', '1', '1']
];

function difficultyOf(groupName, groupLevel) {
    const name = String(groupName || '');
    const level = String(groupLevel || '');
    const low = parseInt(String(level.split(/[-~—–]/)[0] || '').replace(/\D/g, ''), 10);
    let matched = '';
    TIER_TABLE.forEach(([tier, band, value]) => {
        if (matched) return;
        if (name.indexOf(tier) === -1) return;
        const bandLow = Number(band);
        const inBand = bandLow === 80
            ? (!low || low >= 80)
            : bandLow === 55 ? (low >= 55 && low < 80) : (low > 0 && low < 55);
        if (inBand) matched = value;
    });
    if (matched) return matched;
    // 兜底：认识段位但不认识区间时给该段位的最高档
    for (const [tier, , value] of TIER_TABLE) {
        if (name.indexOf(tier) !== -1) return value;
    }
    return '16';
}

// 库街区 area → 我们的 zones 结构（与前端 MinePage.jsx 的解析保持一致）
function buildZones(area) {    const zones = [];
    const list = ((area || {}).areaInfo || {}).stageFightInfoList || [];
    list.forEach(stage => {
        if (!stage || !stage.stageName) return;
        const team = [];
        const subZones = [];
        (stage.areaBuffFightInfoList || []).forEach(bf => {
            if (!bf || !bf.buffName) return;
            subZones.push(bf.buffName);
            (bf.bodyList || []).forEach(item => {
                const info = (item && item.bodyInfo) || {};
                const body = info.body || {};
                if (body.bodyName) team.push({ name: body.bodyName, grade: info.grade || '', id: body.bodyId || '' });
            });
        });
        zones.push({
            name: stage.stageName,
            score: Math.round(Number(stage.point) || 0),
            team,
            subZones,
            times: Number(stage.totalNum) || 0
        });
    });
    return zones;
}

async function loadPlayers() {
    const keys = ['kuro_token', 'role_id', 'role_server', 'role_name'];
    const { data, error } = await supabase
        .from('user_data')
        .select('player_id,data_key,data')
        .in('data_key', keys)
        .limit(8000);
    if (error) throw new Error(`user_data: ${error.code || ''} ${error.message || ''}`);
    const byPlayer = new Map();
    (data || []).forEach(row => {
        const pid = String(row.player_id || '');
        if (!pid) return;
        if (!byPlayer.has(pid)) byPlayer.set(pid, {});
        byPlayer.get(pid)[row.data_key] = row.data;
    });
    const players = [];
    byPlayer.forEach((v, pid) => {
        const token = typeof v.kuro_token === 'string' ? v.kuro_token.trim() : '';
        const uid = v.role_id == null ? '' : String(v.role_id).trim();
        if (!token || !/^\d{4,12}$/.test(uid)) return;
        players.push({
            playerId: pid,
            uid,
            serverId: v.role_server ? String(v.role_server) : '1000',
            roleName: v.role_name ? String(v.role_name).slice(0, 32) : '',
            token
        });
    });
    return players;
}

async function saveSnapshot(p) {
    const week = weekOfNow();
    const { start, finish } = weekWindow(week);
    try {
        await kuroGame('/haru/roleBox/refreshData', p.token, p.uid, p.serverId).catch(() => null);
        const area = await kuroGame('/haru/roleBox/area', p.token, p.uid, p.serverId);
        const difficulty = difficultyOf(area && area.groupName, area && area.groupLevel);
        const zones = buildZones(area);
        if (!zones.length) {
            return {
                uid: p.uid,
                state: 'skip',
                difficulty,
                reason: `${(area && area.groupName) || '未知段位'}${(area && area.groupLevel) ? ' ' + area.groupLevel : ''}｜本周还没打`
            };
        }
        const total = zones.reduce((a, z) => a + z.score, 0);

        const { data: exist } = await supabase
            .from('wz_player_weeks')
            .select('locked,sample_count')
            .eq('uid', p.uid)
            .eq('week', week)
            .maybeSingle();
        if (exist && exist.locked) return { uid: p.uid, state: 'locked', total };

        const settled = finish < Date.now();
        const { error } = await supabase.from('wz_player_weeks').upsert({
            uid: p.uid,
            week,
            difficulty: Number(difficulty) || 16,
            role_name: p.roleName || null,
            total,
            zones,
            week_start: new Date(start).toISOString(),
            week_finish: new Date(finish).toISOString(),
            locked: settled,
            sample_count: (exist && exist.sample_count ? exist.sample_count : 0) + 1,
            updated_at: new Date().toISOString()
        }, { onConflict: 'uid,week' });
        if (error) return { uid: p.uid, state: 'fail', reason: `db ${error.code || ''}` };
        return { uid: p.uid, state: settled ? 'locked' : 'ok', total, zones: zones.length };
    } catch (e) {
        return { uid: p.uid, state: 'fail', reason: String((e && e.message) || e).slice(0, 120) };
    }
}

async function who(req, res) {
    const players = await loadPlayers();
    return json(res, 200, {
        status: 'success',
        data: {
            total: players.length,
            players: players.map(p => ({
                playerId: p.playerId,
                uid: p.uid,
                roleName: p.roleName,
                serverId: p.serverId,
                tokenLen: p.token.length
            }))
        }
    });
}

async function sync(req, res, body) {
    const limit = Math.min(5, Math.max(1, Number(body.limit) || 3));
    const offset = Math.max(0, Number(body.offset) || 0);
    const players = await loadPlayers();
    const slice = players.slice(offset, offset + limit);
    const results = [];
    for (const p of slice) {
        results.push(await saveSnapshot(p));
    }
    return json(res, 200, {
        status: 'success',
        data: {
            total: players.length,
            offset,
            next: offset + slice.length,
            ok: results.filter(r => r.state === 'ok').length,
            locked: results.filter(r => r.state === 'locked').length,
            skip: results.filter(r => r.state === 'skip').length,
            fail: results.filter(r => r.state === 'fail').length,
            results
        }
    });
}

async function peek(req, res, query) {
    const uid = String(query.uid || '').trim();
    if (!/^\d{4,12}$/.test(uid)) return json(res, 400, { status: 'error', message: 'uid 不合法' });
    const players = await loadPlayers();
    const p = players.find(x => x.uid === uid);
    if (!p) return json(res, 404, { status: 'error', error: 'no_token', message: '云端没有这个 uid 的 kuro_token（先登录并同步一次）' });
    try {
        const area = await kuroGame('/haru/roleBox/area', p.token, p.uid, p.serverId);
        const zones = buildZones(area);
        return json(res, 200, {
            status: 'success',
            data: {
                uid,
                roleName: p.roleName,
                serverId: p.serverId,
                total: zones.reduce((a, z) => a + z.score, 0),
                zones: zones.map(z => ({ name: z.name, score: z.score, team: z.team.map(t => t.name) })),
                // 排查用：areaInfo 是否存在、有几个 stage、挑战次数、总分
                probe: {
                    hasAreaInfo: !!(area && area.areaInfo),
                    stages: ((area || {}).areaInfo || {}).stageFightInfoList ? ((area || {}).areaInfo.stageFightInfoList || []).length : null,
                    totalPoint: ((area || {}).areaInfo || {}).totalPoint,
                    totalChallengeTimes: ((area || {}).areaInfo || {}).totalChallengeTimes,
                    keys: Object.keys(area || {}).slice(0, 12)
                }
            }
        });
    } catch (e) {
        return json(res, 502, { status: 'error', error: 'kuro_failed', detail: String((e && e.message) || e).slice(0, 160) });
    }
}

module.exports = async function handler(req, res) {
    try {
        if (String(req.headers['x-wz-token'] || '') !== INGEST_TOKEN) {
            return json(res, 401, { status: 'error', message: 'unauthorized' });
        }
        const query = req.query || {};
        const action = String(query.action || '');
        if (req.method === 'POST') {
            const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
            if (action === 'sync') return await sync(req, res, body);
            return json(res, 404, { status: 'error', message: 'unknown action' });
        }
        if (req.method === 'GET' && action === 'peek') return await peek(req, res, query);
        if (req.method === 'GET' && action === 'who') return await who(req, res);
        return json(res, 405, { status: 'error', message: 'method not allowed' });
    } catch (e) {
        return json(res, 500, { status: 'error', error: 'internal', detail: String((e && e.message) || e).slice(0, 200) });
    }
};
