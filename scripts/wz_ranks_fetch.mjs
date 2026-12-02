#!/usr/bin/env node
// 战区榜单抓取 → 入库（一次性全量 / 每周增量都用这一个脚本）
//
// 用法：
//   node scripts/wz_ranks_fetch.mjs                    # 增量：只补库里缺的周（默认从 488 起）
//   node scripts/wz_ranks_fetch.mjs --from 488 --to 598
//   node scripts/wz_ranks_fetch.mjs --weeks 590 --diffs 16
//   node scripts/wz_ranks_fetch.mjs --dry              # 只抓不入库（排障用）
//
// 说明：源站在 Cloudflare 后面，Vercel 直连被拦（502 upstream_blocked），所以抓取只能在本机或
// GitHub Actions（curl_cffi）里做。抓一次落库 488 起的全部周 × 16 段位，之后「我的」页核对
// 排行榜只读我们自己的库 —— 源站一周只被真正拉一轮，而不是每个用户每次点一下就拉一遍。
import { setTimeout as sleep } from 'node:timers/promises';

const SOURCE = 'https://api.huaxu.app/servers/cn/warzone';
const API_BASE = process.env.HUAXU_API_BASE || 'https://jiatenghui.icu';
const TOKEN = process.env.WZ_INGEST_TOKEN || 'huaxu-wz-mirror-2026';
const START_WEEK = 488;

function arg(name, def) {
    const i = process.argv.indexOf(`--${name}`);
    if (i < 0) return def;
    const v = process.argv[i + 1];
    return v && !v.startsWith('--') ? v : true;
}

const DRY = process.argv.includes('--dry');
const FROM = Number(arg('from', START_WEEK));
const TO = arg('to', null) === null ? null : Number(arg('to'));
const ONLY_WEEKS = arg('weeks', null) ? String(arg('weeks')).split(',').map(Number) : null;
const DIFFS = (() => {
    const raw = arg('diffs', null);
    if (!raw) return Array.from({ length: 16 }, (_, i) => i + 1);
    const out = [];
    for (const part of String(raw).split(',')) {
        if (part.includes('-')) {
            const [a, b] = part.split('-').map(Number);
            for (let d = a; d <= b; d++) out.push(d);
        } else out.push(Number(part));
    }
    return [...new Set(out.filter(d => d >= 1 && d <= 16))].sort((a, b) => a - b);
})();
const CONCURRENCY = Number(arg('concurrency', 4)) || 4;
const RETRIES = Number(arg('retries', 3)) || 3;
// 抓取与入库分两步：先把每周每段位的裁剪结果落盘（--fetch-only），
// 库里表就绪后再 --ingest-only 回放缓存，避免重复打源站
const CACHE_DIR = arg('cache', 'tmp/wz-ranks-cache');
const FETCH_ONLY = process.argv.includes('--fetch-only');
const INGEST_ONLY = process.argv.includes('--ingest-only');

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

function cachePath(week, diff) {
    return path.join(CACHE_DIR, `w${week}-d${diff}.json`);
}

async function readCache(week, diff) {
    try {
        return JSON.parse(await readFile(cachePath(week, diff), 'utf8'));
    } catch {
        return null;
    }
}

async function writeCache(week, diff, data) {
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(cachePath(week, diff), JSON.stringify(data));
}

async function getJson(url, timeout = 60000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
        const res = await fetch(url, {
            signal: ctrl.signal,
            headers: {
                // 源站看 UA：伪装常规 Chrome，避免被判成脚本
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                Accept: 'application/json'
            }
        });
        if (!res.ok) throw new Error(`http ${res.status}`);
        return await res.json();
    } finally {
        clearTimeout(timer);
    }
}

async function fetchWeek(diff, week) {
    for (let attempt = 1; attempt <= RETRIES; attempt++) {
        try {
            return await getJson(`${SOURCE}/${week}/${diff}`);
        } catch (e) {
            if (attempt === RETRIES) throw e;
            await sleep(600 * attempt);
        }
    }
    return null;
}

// 只把需要的字段发出去（原始 payload 200KB+，裁剪后 ~25KB）
function trim(payload) {
    const data = (payload && payload.data) || {};
    const wz = data.warzone || {};
    const area = ((wz.area && wz.area.zones) || []).map(z => ({
        id: z.id,
        name: z.name || '',
        description: z.description || '',
        buffs: (z.buffs || []).map(b => b.name).filter(Boolean)
    }));
    const rows = (data.rankings || []).map(r => ({
        playerId: String((r.player && r.player.id) || ''),
        name: (r.player && r.player.name) || '',
        total: r.score || 0,
        rank: r.rank || 0,
        zones: (r.zones || []).map(z => ({
            id: z.id,
            score: z.score || 0,
            characters: (z.characters || []).map(c => ({
                id: c.id,
                characterName: c.characterName || '',
                frameName: c.frameName || '',
                rank: c.rank || 0
            }))
        }))
    })).filter(r => /^\d{1,12}$/.test(r.playerId));
    return {
        week: wz.activity,
        difficulty: Number(wz.challenge || 0),
        start: wz.start || null,
        finish: wz.end || null,
        area,
        rows
    };
}

// 把缓存/裁剪后的数据转成接口期望的形状（player.id/name + score + buffs:[{name}]）
// 这样旧缓存、旧部署都能直接入库，不依赖服务端是否已更新
function toApiShape(task) {
    const area = (task.area || []).map(z => ({
        id: z.id,
        name: z.name || '',
        description: z.description || '',
        buffs: (z.buffs || []).map(b => (typeof b === 'string' ? { name: b } : { name: b && b.name })).filter(b => b.name)
    }));
    const rows = (task.rows || []).map(r => {
        const playerId = r.playerId != null ? r.playerId : r.player && r.player.id;
        const name = r.name != null ? r.name : r.player && r.player.name;
        const score = r.total != null ? r.total : r.score;
        return {
            player: { id: playerId, name: name || '' },
            score: score || 0,
            rank: r.rank || 0,
            zones: (r.zones || []).map(z => ({
                id: z.id,
                score: z.score || 0,
                characters: (z.characters || []).map(c => ({
                    id: c.id,
                    characterName: c.characterName || '',
                    frameName: c.frameName || '',
                    rank: c.rank || 0
                }))
            }))
        };
    }).filter(r => /^\d{1,12}$/.test(String(r.player.id)));
    return {
        week: task.week,
        difficulty: task.difficulty != null ? task.difficulty : task.diff,
        start: task.start || null,
        end: task.finish || task.end || null,
        area,
        rows
    };
}

async function ingest(task) {
    const payload = toApiShape(task);
    const res = await fetch(`${API_BASE}/api/wz-ranks?action=ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-wz-token': TOKEN },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(45000)
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`ingest ${res.status}: ${text.slice(0, 200)}`);
    const json = JSON.parse(text);
    if (!json.count) throw new Error(`ingest 写入 0 行（week=${task.week} diff=${task.diff}）`);
    return json;
}

// 每周一次性上报覆盖度
async function postWeek({ week, difficulties, rows, start, finish }) {
    const res = await fetch(`${API_BASE}/api/wz-ranks?action=week`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-wz-token': TOKEN },
        body: JSON.stringify({ week, difficulties, rows, start, finish }),
        signal: AbortSignal.timeout(30000)
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`week ${res.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text);
}

async function loadCoverage() {
    const res = await fetch(`${API_BASE}/api/wz-ranks?coverage=1`);
    const json = await res.json();
    if (!res.ok) throw new Error(`coverage ${res.status}: ${JSON.stringify(json).slice(0, 200)}`);
    const done = new Set();
    for (const w of (json.data && json.data.coverage) || []) {
        for (const d of (w.difficulties || [])) done.add(`${w.week}:${d}`);
    }
    return { done, weeks: (json.data && json.data.coverage) || [] };
}

async function latestWeek() {
    const json = await getJson(`${SOURCE}/current/16`);
    return Number(json.data.warzone.activity) || 0;
}

async function main() {
    console.log(`[wz-ranks] api=${API_BASE} from=${FROM} to=${TO ?? 'latest-1'} diffs=${DIFFS.length} concurrency=${CONCURRENCY}${DRY ? ' (dry)' : ''}`);

    let toWeek = TO;
    if (!ONLY_WEEKS && !toWeek) {
        const latest = await latestWeek();
        toWeek = latest - 1;
        console.log(`[wz-ranks] 源站当前周 ${latest}，镜像到 ${toWeek}`);
    }

    let done = new Set();
    if (!DRY && !FETCH_ONLY) {
        try {
            const cov = await loadCoverage();
            done = cov.done;
            console.log(`[wz-ranks] 库里已有 ${cov.weeks.length} 周（${cov.done.size} 个周/段位组合），自动跳过`);
        } catch (e) {
            console.warn('[wz-ranks] 读库失败，按全量处理：', e.message);
        }
    }

    const weeks = ONLY_WEEKS || Array.from({ length: Math.max(0, toWeek - FROM + 1) }, (_, i) => FROM + i);
    const tasks = [];
    for (const week of weeks) {
        for (const diff of DIFFS) {
            if (done.has(`${week}:${diff}`)) continue;
            tasks.push({ week, diff });
        }
    }
    console.log(`[wz-ranks] 待抓取 ${tasks.length} 个（周 × 段位）`);

    let ok = 0, empty = 0, fail = 0, totalRows = 0;
    const failures = [];
    const weekStats = new Map();
    let cursor = 0;
    const started = Date.now();

    function statOf(week) {
        let st = weekStats.get(week);
        if (!st) { st = { difficulties: [], rows: 0, start: null, finish: null }; weekStats.set(week, st); }
        return st;
    }

    async function worker(id) {
        while (cursor < tasks.length) {
            const task = tasks[cursor++];
            const label = `w${task.week}/d${task.diff}`;
            try {
                // 入库阶段只读缓存；抓取阶段缓存命中就跳过（命中缓存但还没入库时要补入库）
                let taskData = await readCache(task.week, task.diff);
                if (taskData) {
                    if (!taskData.empty && !DRY && !FETCH_ONLY) {
                        await prefill(async () => ingest({ ...taskData, week: task.week, difficulty: task.diff }));
                    }
                    const st = statOf(task.week);
                    st.difficulties.push(task.diff);
                    st.start = st.start || taskData.start || null;
                    st.finish = st.finish || taskData.finish || null;
                    if (taskData.empty) empty++;
                    else { ok++; totalRows += (taskData.rows || []).length; st.rows += (taskData.rows || []).length; }
                    if ((ok + empty) % 25 === 0) console.log(`[wz-ranks] 进度 ${ok + empty}/${tasks.length}（成功 ${ok}，空榜 ${empty}，失败 ${fail}）`);
                    continue;
                }
                if (INGEST_ONLY) { fail++; failures.push(`${label}: 缓存缺失`); continue; }

                const payload = await fetchWeek(task.diff, task.week);
                taskData = trim(payload);
                if (!taskData.rows.length) {
                    empty++;
                    await writeCache(task.week, task.diff, { empty: true });
                    const st2 = statOf(task.week);
                    st2.difficulties.push(task.diff);
                    if (ok + empty + fail <= 3 || (ok + empty + fail) % 50 === 0) console.log(`[${label}] 无榜单数据（该段位该周没开）`);
                    continue;
                }
                await writeCache(task.week, task.diff, { ...taskData, week: task.week, difficulty: task.diff });
                if (!DRY && !FETCH_ONLY) await prefill(async () => ingest({ ...taskData, week: task.week, difficulty: task.diff }));
                ok++;
                totalRows += taskData.rows.length;
                const st3 = statOf(task.week);
                st3.difficulties.push(task.diff);
                st3.rows += taskData.rows.length;
                st3.start = st3.start || taskData.start || null;
                st3.finish = st3.finish || taskData.finish || null;
                if (ok % 20 === 0 || ok <= 3) {
                    const rate = (ok / ((Date.now() - started) / 1000)).toFixed(2);
                    console.log(`[${label}] ok rows=${taskData.rows.length} 进度 ${ok}/${tasks.length} (${rate}/s)`);
                }
            } catch (e) {
                fail++;
                failures.push(`${label}: ${e.message}`);
                console.warn(`[${label}] 失败：${e.message}`);
            }
            await sleep(120);
        }
    }

    // 单个组合的入库带重试（服务端偶发 5xx / 连接被掐）
    async function prefill(fn) {
        let lastErr;
        for (let i = 1; i <= 3; i++) {
            try { return await fn(); } catch (e) {
                lastErr = e;
                if (/写入 0 行|forbidden|week 无效/.test(e.message)) break;
                await sleep(800 * i);
            }
        }
        throw lastErr;
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length || 1) }, (_, i) => worker(i)));

    // 每周一次性上报覆盖度（避免同周并发写同一行）
    if (!DRY && !FETCH_ONLY) {
        let weekOk = 0;
        for (const [week, st] of [...weekStats.entries()].sort((a, b) => a[0] - b[0])) {
            try {
                await postWeek({ week, difficulties: st.difficulties, rows: st.rows, start: st.start, finish: st.finish });
                weekOk++;
            } catch (e) {
                console.warn(`[w${week}] 覆盖度上报失败：${e.message}`);
            }
        }
        console.log(`[wz-ranks] 覆盖度已上报 ${weekOk}/${weekStats.size} 周`);
    }

    const mins = ((Date.now() - started) / 60000).toFixed(1);
    console.log(`\n[wz-ranks] 完成：成功 ${ok}，空榜 ${empty}，失败 ${fail}，写入 ${totalRows} 行，耗时 ${mins} 分钟`);
    if (failures.length) {
        console.log('[wz-ranks] 失败清单（重跑本脚本会自动补）：');
        for (const f of failures.slice(0, 30)) console.log('  -', f);
        if (failures.length > 30) console.log(`  ... 共 ${failures.length} 条`);
    }
}

main().catch(e => {
    console.error('[wz-ranks] 致命错误：', e);
    process.exit(1);
});
