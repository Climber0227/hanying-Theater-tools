// Vercel Serverless Function: 战区榜单镜像库
// 目的：源站 api.huaxu.app 在 Cloudflare 后面（Vercel 直连被拦），榜单只在抓取端（本机/ Actions）
//       拉一次落库；之后「我的」页核对历史、算同阵容名次全部读这里，源站一周只被拉一次。
//
// POST /api/wz-ranks?action=ingest
//   body: { week, difficulty, start, finish,
//           area: [{ id, name, description, buffs: [name] }],
//           rows: [{ playerId, name, total, rank, zones: [{ id, score, characters: [{ id, characterName, frameName, rank }] }] }] }
// GET  /api/wz-ranks?playerId=27826672   → 该玩家在库里的每周记录 + 全部已入库周（供「未上榜」判定）
// GET  /api/wz-ranks?coverage=1          → 只取已入库周（抓取端续传用）

const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
const supabaseKey = (process.env.SUPABASE_SERVICE_KEY || '').replace(/[\r\n\s]/g, '');
const supabase = createClient(supabaseUrl, supabaseKey);

const INGEST_TOKEN = (process.env.WZ_INGEST_TOKEN || 'huaxu-wz-mirror-2026').trim();
const MAX_WEEK = 2000;
const MIN_WEEK = 400;
const MAX_ROWS = 200;

const RANK_TO_GRADE = { 1: 'B', 2: 'A', 3: 'S', 4: 'SS', 5: 'SSS', 6: 'SSS+' };

// 机制 → 怪物数量标签（与前端 extractZoneTags / historyRebuild.zoneTags 同规则）
function zoneTags(full) {
    const desc = (full && full.description) || '';
    const mech = desc.split('：')[0].split(':')[0];
    const monster = mech === '困兽犹斗' ? '单怪' : mech === '祸不单行' ? '双怪' : mech ? '群怪' : '';
    return { mech, monster };
}

function teamKey(chars) {
    return (chars || []).map(c => `${c.id}-${c.rank || 0}`).sort().join('|');
}

function num(v) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

// 榜单原始 payload → 待入库行；同时按「区 + 阵容」算同阵容名次
function buildRows(week, difficulty, area, list) {
    const areaMeta = new Map((area || []).map(z => [String(z.id), z]));
    const rows = [];
    for (const r of list) {
        // 兼容两种行格式：原始 rankings（player.id/name + score）与抓取脚本裁剪后的（playerId/name + total）
        const player = (r && r.player) || { id: r && r.playerId, name: r && r.name };
        const playerId = String(player.id == null ? '' : player.id);
        if (!/^\d{1,12}$/.test(playerId)) continue;
        const scoreOf = x => (x && x.score != null ? x.score : x && x.total);
        const zones = [];
        for (const zd of (r.zones || [])) {
            if (!zd || zd.id == null) continue;
            const id = Number(zd.id);
            const full = areaMeta.get(String(id)) || {};
            const tags = zoneTags(full);
            const chars = (zd.characters || []).slice(0, 3).map(c => ({
                id: Number(c.id) || 0,
                characterName: String(c.characterName || '').slice(0, 16),
                frameName: String(c.frameName || '').slice(0, 16),
                rank: Number(c.rank) || 0,
                grade: RANK_TO_GRADE[c.rank] || ''
            }));
            zones.push({
                id,
                name: String(full.name || `区${zones.length + 1}`).slice(0, 16),
                mech: String(tags.mech || '').slice(0, 12),
                monster: tags.monster,
                score: num(zd.score),
                chars
            });
        }
        if (zones.length === 0) continue;
        const total = scoreOf(r) != null ? num(scoreOf(r)) : zones.reduce((a, z) => a + z.score, 0);
        rows.push({
            playerId,
            playerName: String(player.name || '').slice(0, 40),
            total,
            rank: Number(r.rank) || 0,
            zones
        });
    }

    // 源站偶发同一玩家在同一批次里出现两次（分页/并列重复），按 playerId 去重，
    // 否则 upsert 会报 21000（ON CONFLICT DO UPDATE cannot affect row a second time）
    const seen = new Set();
    const uniq = [];
    for (const row of rows) {
        if (seen.has(row.playerId)) continue;
        seen.add(row.playerId);
        uniq.push(row);
    }

    // 同阵容名次：同区、同阵容的玩家按该区分数降序（并列同名次，与源站一致）
    for (const row of uniq) {
        for (const z of row.zones) {
            const peers = [];
            for (const other of uniq) {
                const oz = other.zones.find(x => x.id === z.id);
                if (oz) peers.push({ pid: other.playerId, score: oz.score, key: teamKey(oz.chars) });
            }
            const mineKey = teamKey(z.chars);
            const same = peers.filter(p => p.key === mineKey).sort((a, b) => b.score - a.score);
            const idx = same.findIndex(p => p.pid === row.playerId);
            z.rank = { rank: idx >= 0 ? idx + 1 : 0, total: same.length };
        }
    }

    return uniq.map(r => ({
        week,
        difficulty,
        player_id: r.playerId,
        player_name: r.playerName,
        total: r.total,
        rank_no: r.rank,
        zones: r.zones,
        updated_at: new Date().toISOString()
    }));
}

async function readCoverage() {
    const { data, error } = await supabase
        .from('wz_rank_weeks')
        .select('week,difficulties,start,finish,rows')
        .order('week', { ascending: true });
    if (error) throw error;
    return data || [];
}

async function ingest(req, res, body) {
    const token = String(req.headers['x-wz-token'] || '').trim();
    if (!INGEST_TOKEN || token !== INGEST_TOKEN) return res.status(403).json({ error: 'forbidden' });

    const week = parseInt(body.week, 10);
    const difficulty = parseInt(body.difficulty, 10);
    const list = Array.isArray(body.rows) ? body.rows : [];
    if (!Number.isInteger(week) || week < MIN_WEEK || week > MAX_WEEK) return res.status(400).json({ error: 'week 无效' });
    if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 16) return res.status(400).json({ error: 'difficulty 无效' });
    if (list.length > MAX_ROWS) return res.status(400).json({ error: 'rows 过多' });

    const rows = buildRows(week, difficulty, Array.isArray(body.area) ? body.area : [], list);

    if (rows.length > 0) {
        const { error } = await supabase
            .from('wz_rank_rows')
            .upsert(rows, { onConflict: 'week,difficulty,player_id' });
        if (error) {
            console.error('wz-ranks upsert error:', error.code, error.message);
            const missing = error.code === '42P01'
                || error.code === 'PGRST205'
                || /could not find the table|schema cache/i.test(error.message || '');
            return res.status(missing ? 503 : 500).json({
                error: missing ? 'table_missing' : '入库失败',
                detail: error.code
            });
        }
    }

    // 覆盖度由抓取脚本单独、每周一次地上报（见 action=week），
    // 避免同周多个段位并发 read-modify-write 同一行造成锁等待
    return res.status(200).json({ status: 'success', count: rows.length, week, difficulty });
}

// 每周一次上报「已入库段位」，脚本在所有段位跑完后调用
async function ingestWeek(req, res, body) {
    const token = String(req.headers['x-wz-token'] || '').trim();
    if (!INGEST_TOKEN || token !== INGEST_TOKEN) return res.status(403).json({ error: 'forbidden' });

    const week = parseInt(body.week, 10);
    if (!Number.isInteger(week) || week < MIN_WEEK || week > MAX_WEEK) return res.status(400).json({ error: 'week 无效' });
    const diffs = [...new Set((Array.isArray(body.difficulties) ? body.difficulties : [])
        .map(d => parseInt(d, 10))
        .filter(d => Number.isInteger(d) && d >= 1 && d <= 16))].sort((a, b) => a - b);
    const rowCount = Math.max(0, parseInt(body.rows, 10) || 0);

    const { error } = await supabase.from('wz_rank_weeks').upsert({
        week,
        difficulties: diffs,
        start: body.start || null,
        finish: body.finish || null,
        rows: rowCount,
        updated_at: new Date().toISOString()
    }, { onConflict: 'week' });
    if (error) {
        console.error('wz-ranks week upsert error:', error.code, error.message);
        const missing = error.code === '42P01' || error.code === 'PGRST205'
            || /could not find the table|schema cache/i.test(error.message || '');
        return res.status(missing ? 503 : 500).json({ error: missing ? 'table_missing' : '覆盖度写入失败', detail: error.code });
    }
    return res.status(200).json({ status: 'success', week, difficulties: diffs, rows: rowCount });
}

module.exports = async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-wz-token');
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'OPTIONS') return res.status(200).end();

    try {
        if (req.method === 'POST') {
            let body;
            try {
                body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
            } catch { return res.status(400).json({ error: '无效请求' }); }
            const action = String((req.query && req.query.action) || '');
            if (action === 'week') return await ingestWeek(req, res, body);
            return await ingest(req, res, body);
        }

        if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

        const query = req.query || {};
        if (String(query.coverage || '') === '1') {
            const coverage = await readCoverage();
            res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=3600');
            return res.status(200).json({ status: 'success', data: { coverage } });
        }

        const playerId = String(query.playerId || '').trim();
        if (!/^\d{1,12}$/.test(playerId)) return res.status(400).json({ error: 'playerId 无效' });

        const { data, error } = await supabase
            .from('wz_rank_rows')
            .select('week,difficulty,player_name,total,rank_no,zones')
            .eq('player_id', playerId)
            .order('week', { ascending: false });
        if (error) {
            console.error('wz-ranks select error:', error.code, error.message);
            const missing = error.code === '42P01' || error.code === 'PGRST205' || /could not find the table|schema cache/i.test(error.message || '');
            return res.status(missing ? 503 : 500).json({ error: missing ? 'table_missing' : '查询失败', detail: error.code });
        }

        const coverage = await readCoverage().catch(() => []);
        res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=300');
        return res.status(200).json({
            status: 'success',
            data: {
                playerId,
                weeks: (data || []).map(r => ({
                    week: r.week,
                    difficulty: r.difficulty,
                    name: r.player_name,
                    total: r.total == null ? 0 : Number(r.total),
                    rank: r.rank_no || 0,
                    zones: r.zones || []
                })),
                coverage
            }
        });
    } catch (err) {
        console.error('wz-ranks error:', err && err.message);
        return res.status(500).json({ error: '服务器错误' });
    }
};
