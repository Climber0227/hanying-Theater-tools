// Vercel Serverless Function: 用户数据 CRUD
// GET    /api/user-data          Header: Authorization: Bearer <token>
// PUT    /api/user-data          Header: Authorization: Bearer <token>, Body: { key, data }
// DELETE /api/user-data          Header: Authorization: Bearer <token>, Body: { key }

const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
const supabaseKey = (process.env.SUPABASE_SERVICE_KEY || '').replace(/[\r\n\s]/g, '');
const supabase = createClient(supabaseUrl, supabaseKey);

const BASE_KEYS = [
    'role_id', 'role_server', 'role_name', 'bind', 'history', 'follows', 'kuro_token', 'kuro_phone'];
// 分数改为按游戏 UID 存：wz_scores:46126488 / ppc_scores:46126488
// 无后缀的 wz_scores / ppc_scores 是旧数据（整包，未区分角色），保留可读可写，用于迁移期兼容
const SCORE_KEY_RE = /^(wz|ppc)_scores(:\d{4,12})?$/;
const isScoreKey = k => typeof k === 'string' && SCORE_KEY_RE.test(k);
const isAllowedKey = k => BASE_KEYS.indexOf(k) >= 0 || isScoreKey(k);
const backupKeyOf = k => (isScoreKey(k) ? `${k}_bak` : null);
const ALLOWED_KEYS = BASE_KEYS;   // 兼容旧引用
const READABLE_KEYS = BASE_KEYS;  // 兼容旧引用

// 新写入的周数明显少于旧值时不直接覆盖：合并（本地已有的周不丢），并把旧值留到 *_bak
function mergeScoreArrays(oldVal, newVal) {
    if (!Array.isArray(oldVal) || !Array.isArray(newVal)) return null;
    const byWeek = new Map();
    const push = rec => {
        if (!rec || typeof rec !== 'object' || rec.week == null) return;
        const w = String(rec.week);
        const prev = byWeek.get(w);
        if (!prev) { byWeek.set(w, rec); return; }
        const a = Number(prev.timestamp) || 0;
        const b = Number(rec.timestamp) || 0;
        if (b > a) byWeek.set(w, rec);
    };
    oldVal.forEach(push);
    newVal.forEach(push);
    return [...byWeek.values()].sort((x, y) => (Number(y.week) || 0) - (Number(x.week) || 0));
}

// 从 Authorization header 提取 token
function getToken(req) {
    const auth = req.headers.authorization;
    if (auth && auth.startsWith('Bearer ')) {
        return auth.slice(7);
    }
    // 兼容 query 参数（GET 请求降级）
    return req.query?.token || null;
}

// 验证 session token，返回 player_id 或 null
async function verifyToken(token) {
    if (!token) return null;

    const { data: session } = await supabase
        .from('sessions')
        .select('player_id, expires_at')
        .eq('token', token)
        .single();

    if (!session) return null;

    // 检查是否过期
    if (new Date(session.expires_at) < new Date()) {
        await supabase.from('sessions').delete().eq('token', token);
        return null;
    }

    return session.player_id;
}

module.exports = async function handler(req, res) {
    // CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    try {
        const token = getToken(req);
        const playerId = await verifyToken(token);

        if (!playerId) {
            return res.status(401).json({ error: '登录已过期，请重新登录' });
        }

        // GET: 获取所有用户数据
        if (req.method === 'GET') {
            const { data, error } = await supabase
                .from('user_data')
                .select('data_key, data')
                .eq('player_id', playerId);

            if (error) {
                console.error('Fetch data error:', error);
                return res.status(500).json({ error: '获取数据失败' });
            }

            const result = {};
            data.forEach(row => {
                result[row.data_key] = row.data;
            });

            return res.status(200).json({ status: 'success', data: result });
        }

        // PUT: 保存单条数据
        if (req.method === 'PUT') {
            const { key, data: payload } = req.body;

            if (!isAllowedKey(key)) {
                return res.status(400).json({ error: '无效的数据类型' });
            }

            // 先把旧值读出来：分数类做合并 + 留一版备份，防止旧客户端/并发请求把历史覆盖掉
            // 例外：客户端显式声明本次是「用户主动删除」（x-huaxu-shrink: 1），此时不合并，只留备份
            const allowShrink = String(req.headers['x-huaxu-shrink'] || '') === '1';
            let toSave = payload;
            const backupKey = backupKeyOf(key);
            if (backupKey) {
                const { data: rows } = await supabase
                    .from('user_data')
                    .select('data_key, data')
                    .eq('player_id', playerId)
                    .in('data_key', [key]);
                const old = rows && rows.length ? rows[0].data : null;
                if (Array.isArray(old)) {
                    if (!allowShrink) {
                        const merged = mergeScoreArrays(old, payload);
                        if (merged) toSave = merged;
                    }
                    // 新值缺少旧值里的周 → 说明有一次"缩水"写入，把旧值归档一份（只归档，不做频繁写）
                    const newWeeks = new Set((Array.isArray(payload) ? payload : []).map(r => String(r && r.week)));
                    const lost = old.filter(r => r && r.week != null && !newWeeks.has(String(r.week))).length;
                    if (lost > 0) {
                        await supabase.from('user_data').upsert({
                            player_id: playerId,
                            data_key: backupKey,
                            data: old,
                            updated_at: new Date().toISOString()
                        }, { onConflict: 'player_id,data_key' });
                    }
                }
            }

            const { error } = await supabase
                .from('user_data')
                .upsert({
                    player_id: playerId,
                    data_key: key,
                    data: toSave,
                    updated_at: new Date().toISOString()
                }, {
                    onConflict: 'player_id,data_key'
                });

            if (error) {
                console.error('Save data error:', error);
                return res.status(500).json({ error: '保存失败' });
            }

            return res.status(200).json({ status: 'success' });
        }

        // DELETE: 删除单条数据
        if (req.method === 'DELETE') {
            const { key } = req.body;

            if (!isAllowedKey(key)) {
                return res.status(400).json({ error: '无效的数据类型' });
            }

            const { error } = await supabase
                .from('user_data')
                .delete()
                .eq('player_id', playerId)
                .eq('data_key', key);

            if (error) {
                console.error('Delete data error:', error);
                return res.status(500).json({ error: '删除失败' });
            }

            return res.status(200).json({ status: 'success' });
        }

        return res.status(405).json({ error: 'Method not allowed' });
    } catch (error) {
        console.error('User data error:', error);
        return res.status(500).json({ error: '服务器错误' });
    }
};
