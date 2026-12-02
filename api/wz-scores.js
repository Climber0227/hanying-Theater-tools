// Vercel Serverless Function: 玩家每周快照（站点自己的数据）
// 口径：库街区同步是官方数据，能覆盖榜外玩家，但拿不到历史周 → 每次同步都落一份快照，
//       同一周反复更新，直到该周结算（week_finish 已过）就锁定，之后只读。
//
// POST /api/wz-scores?action=ingest
//   header: authorization: Bearer <登录 token> 或 x-wz-token: <WZ_INGEST_TOKEN>
//   body: { uid, week, difficulty, roleName, total, zones, start, finish }
//   → { ok, locked, created }
// GET  /api/wz-scores?uid=46126488[&from=488][&to=598]
//   → { status:'success', data:{ weeks:[...] } }

const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
const supabaseKey = (process.env.SUPABASE_SERVICE_KEY || '').replace(/[\r\n\s]/g, '');
const supabase = createClient(supabaseUrl, supabaseKey);

const INGEST_TOKEN = (process.env.WZ_INGEST_TOKEN || 'huaxu-wz-mirror-2026').trim();
const CRON_SECRET = (process.env.CRON_SECRET || '').trim();
const MIN_WEEK = 400;
const MAX_WEEK = 2000;

function json(res, code, body, cache) {
    res.statusCode = code;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', cache || 'no-store');
    res.end(JSON.stringify(body));
}

function num(v) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

// 校验登录 token，返回 player_id；失败返回 null
async function authPlayer(req) {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (!token) return null;
    const { data, error } = await supabase
        .from('sessions')
        .select('player_id, expires_at')
        .eq('token', token)
        .maybeSingle();
    if (error || !data) return null;
    if (data.expires_at && new Date(data.expires_at).getTime() < Date.now()) return null;
    return data.player_id;
}

function isTableMissing(error) {
    const code = error && (error.code || '');
    const msg = (error && (error.message || '')) + ' ' + (error && (error.details || ''));
    return code === '42P01' || code === 'PGRST205' || /could not find the table|schema cache/i.test(msg);
}

async function ingest(req, res, body) {
    const provided = String(req.headers['x-wz-token'] || '') === INGEST_TOKEN
        || (!!CRON_SECRET && String(req.headers['x-cron-secret'] || '') === CRON_SECRET);
    const player = provided ? (body.uid ? String(body.uid) : '') : await authPlayer(req);
    if (!provided && !player) return json(res, 401, { status: 'error', message: '未登录或 token 失效' });

    const uid = String(body.uid || player || '').trim();
    if (!/^\d{4,12}$/.test(uid)) return json(res, 400, { status: 'error', message: 'uid 不合法' });
    const week = Number(body.week);
    if (!Number.isInteger(week) || week < MIN_WEEK || week > MAX_WEEK) {
        return json(res, 400, { status: 'error', message: 'week 不合法' });
    }
    const difficulty = Number(body.difficulty);
    if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 16) {
        return json(res, 400, { status: 'error', message: 'difficulty 不合法' });
    }

    const finish = body.finish ? new Date(body.finish) : null;
    const start = body.start ? new Date(body.start) : null;
    const settled = !!(finish && finish.getTime() < Date.now());

    const { data: exist, error: findErr } = await supabase
        .from('wz_player_weeks')
        .select('locked, sample_count, total')
        .eq('uid', uid)
        .eq('week', week)
        .maybeSingle();
    if (findErr) {
        if (isTableMissing(findErr)) {
            return json(res, 503, { status: 'error', error: 'table_missing', detail: 'wz_player_weeks' });
        }
        return json(res, 500, { status: 'error', error: 'query_failed', detail: findErr.code || '' });
    }

    // 已锁定的周（结算过）不再接受新快照，只返回现状，防止事后覆盖结算值
    if (exist && exist.locked) {
        return json(res, 200, { status: 'success', data: { locked: true, created: false, week, total: exist.total } });
    }

    const zones = Array.isArray(body.zones) ? body.zones.slice(0, 6) : [];
    const row = {
        uid,
        week,
        difficulty,
        role_name: body.roleName ? String(body.roleName).slice(0, 32) : null,
        total: num(body.total),
        zones,
        week_start: start && !isNaN(start) ? start.toISOString() : null,
        week_finish: finish && !isNaN(finish) ? finish.toISOString() : null,
        locked: settled,
        sample_count: (exist && exist.sample_count ? exist.sample_count : 0) + 1,
        updated_at: new Date().toISOString()
    };

    const { error: upErr } = await supabase
        .from('wz_player_weeks')
        .upsert(row, { onConflict: 'uid,week' });
    if (upErr) {
        if (isTableMissing(upErr)) {
            return json(res, 503, { status: 'error', error: 'table_missing', detail: 'wz_player_weeks' });
        }
        return json(res, 500, { status: 'error', error: 'write_failed', detail: upErr.code || '' });
    }
    return json(res, 200, { status: 'success', data: { locked: settled, created: !exist, week, total: row.total } });
}

async function list(req, res, query) {
    const uid = String(query.uid || '').trim();
    if (!/^\d{4,12}$/.test(uid)) return json(res, 400, { status: 'error', message: 'uid 不合法' });
    const from = Math.max(MIN_WEEK, Number(query.from) || MIN_WEEK);
    const to = Math.min(MAX_WEEK, Number(query.to) || MAX_WEEK);

    let q = supabase
        .from('wz_player_weeks')
        .select('uid,week,difficulty,role_name,total,zones,week_start,week_finish,locked,sample_count,updated_at')
        .eq('uid', uid)
        .gte('week', from)
        .lte('week', to)
        .order('week', { ascending: false })
        .limit(400);
    const { data, error } = await q;
    if (error) {
        if (isTableMissing(error)) {
            return json(res, 503, { status: 'error', error: 'table_missing', detail: 'wz_player_weeks' });
        }
        return json(res, 500, { status: 'error', error: 'query_failed', detail: error.code || '' });
    }
    return json(res, 200, { status: 'success', data: { uid, weeks: data || [] } }, 'public, s-maxage=30');
}

// GET /api/wz-scores?action=targets&limit=50&offset=0
//   header: x-cron-secret: <CRON_SECRET>
//   返回绑定了库街区的玩家（含 token），供每天 18:30 的定时任务逐个拉分
//   只把 token 给持有 CRON_SECRET 的调度方，接口本身不缓存
async function targets(req, res, query) {
    if (!CRON_SECRET || String(req.headers['x-cron-secret'] || '') !== CRON_SECRET) {
        return json(res, 401, { status: 'error', message: 'unauthorized' });
    }
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
    const offset = Math.max(0, Number(query.offset) || 0);
    const keys = ['kuro_token', 'role_id', 'role_server', 'role_name'];
    const { data, error } = await supabase
        .from('user_data')
        .select('player_id,data_key,data')
        .in('data_key', keys)
        .limit(8000);
    if (error) {
        if (isTableMissing(error)) {
            return json(res, 503, { status: 'error', error: 'table_missing', detail: 'user_data' });
        }
        return json(res, 500, { status: 'error', error: 'query_failed', detail: error.code || '' });
    }
    const byPlayer = new Map();
    (data || []).forEach(row => {
        const pid = String(row.player_id || '');
        if (!pid) return;
        if (!byPlayer.has(pid)) byPlayer.set(pid, {});
        byPlayer.get(pid)[row.data_key] = row.data;
    });
    const all = [];
    byPlayer.forEach((v, pid) => {
        const token = typeof v.kuro_token === 'string' ? v.kuro_token.trim() : '';
        const uid = v.role_id == null ? '' : String(v.role_id).trim();
        if (!token || !/^\d{4,12}$/.test(uid)) return; // 没绑库街区或没拿到游戏 uid 的跳过
        all.push({
            playerId: pid,
            uid,
            serverId: v.role_server ? String(v.role_server) : '1000',
            roleName: v.role_name ? String(v.role_name).slice(0, 32) : '',
            token
        });
    });
    return json(res, 200, {
        status: 'success',
        data: { total: all.length, offset, limit, players: all.slice(offset, offset + limit) }
    });
}

// POST /api/wz-scores?action=purge
//   header: x-wz-token 或 x-cron-secret
//   body: { uid, week }  删除某个快照（运维/测试用，不暴露给前端）
async function purge(req, res, body) {
    const provided = String(req.headers['x-wz-token'] || '') === INGEST_TOKEN
        || (!!CRON_SECRET && String(req.headers['x-cron-secret'] || '') === CRON_SECRET);
    if (!provided) return json(res, 401, { status: 'error', message: 'unauthorized' });
    const uid = String(body.uid || '').trim();
    if (!/^\d{4,12}$/.test(uid)) return json(res, 400, { status: 'error', message: 'uid 不合法' });
    let q = supabase.from('wz_player_weeks').delete().eq('uid', uid);
    if (body.week != null) q = q.eq('week', Number(body.week));
    const { error } = await q;
    if (error) {
        if (isTableMissing(error)) return json(res, 503, { status: 'error', error: 'table_missing', detail: 'wz_player_weeks' });
        return json(res, 500, { status: 'error', error: 'delete_failed', detail: error.code || '' });
    }
    return json(res, 200, { status: 'success', data: { uid, week: body.week != null ? Number(body.week) : null } });
}

module.exports = async function handler(req, res) {
    try {
        const query = req.query || {};
        const action = String(query.action || '');
        if (req.method === 'POST') {
            const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
            if (action === 'ingest') return await ingest(req, res, body);
            if (action === 'purge') return await purge(req, res, body);
            return json(res, 404, { status: 'error', message: 'unknown action' });
        }
        if (req.method === 'GET') {
            if (action === 'targets') return await targets(req, res, query);
            return await list(req, res, query);
        }
        return json(res, 405, { status: 'error', message: 'method not allowed' });
    } catch (e) {
        return json(res, 500, { status: 'error', error: 'internal', detail: String((e && e.message) || e).slice(0, 200) });
    }
};
