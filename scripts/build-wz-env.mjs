#!/usr/bin/env node
// 生成「官方每周环境」数据集（只含官方随机出来的东西，不含任何玩家数据）
//
// 输出：public/data/wz-env.json
//   [{ week, start, finish, zoneCount, zones: [{ id, name, mech, mechDesc, buffs, weathers: [{name, description}] }] }]
//
// 数据来源：https://api.huaxu.app/servers/cn/warzone/{week}/16
//   同一周 16 个段位共用同一套区，只有传奇/英雄多开第 3 区，
//   所以取传奇档（16）的 area 就是本周「完整环境」。
//
// 用法：
//   node scripts/build-wz-env.mjs                 # 488 → 现在
//   node scripts/build-wz-env.mjs --from 560
//   node scripts/build-wz-env.mjs --concurrency 4
import fs from 'fs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const FROM = parseInt(flag('from', '488'), 10);
const TO = parseInt(flag('to', '0'), 10);
const CONC = Math.max(1, parseInt(flag('concurrency', '4'), 10));
const OUT = flag('out', 'public/data/wz-env.json');
// --raw-dir：从本地已抓好的原始响应目录读取（GitHub Actions 里由 curl_cffi 抓，绕 Cloudflare）
const RAW_DIR = flag('raw-dir', '');
// --merge：保留输出文件里已有的周，只覆盖本次抓到的周（Actions 里只抓新周时用）
const MERGE = args.includes('--merge');

function readRaw(name) {
    if (!RAW_DIR) return null;
    const file = `${RAW_DIR}/${name}.json`;
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

async function getJson(url, tries = 3) {
    for (let i = 0; i < tries; i += 1) {
        try {
            const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(25000) });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return await r.json();
        } catch (e) {
            if (i === tries - 1) throw e;
            await new Promise(r => setTimeout(r, 600 * (i + 1)));
        }
    }
}

function pickArea(wz) {
    const zones = (wz.area && wz.area.zones) || [];
    return zones.map(z => ({
        id: z.id,
        name: z.name,
        mech: (z.description || '').split('：')[0].split(':')[0].trim(),
        mechDesc: z.description || '',
        buffs: (z.buffs || []).map(b => (typeof b === 'string' ? b : (b && b.name) || '')).filter(Boolean),
        weathers: (z.weathers || []).map(w => ({ name: w.name, description: w.description || '' }))
    }));
}

async function main() {
    // 先拿当前周，确定上界
    const cur = readRaw('current') || (await getJson('https://api.huaxu.app/servers/cn/warzone/current/16'));
    const currentWeek = cur?.data?.warzone?.activity;
    if (!Number.isInteger(currentWeek)) throw new Error('拿不到当前周号');
    const to = TO > 0 ? TO : currentWeek;
    const weeks = [];
    for (let w = FROM; w <= to; w += 1) weeks.push(w);
    console.log(`抓取 ${weeks.length} 周（${FROM} → ${to}，当前周 ${currentWeek}，并发 ${CONC}）`);

    const out = new Map();
    let done = 0;
    const queue = [...weeks];
    const worker = async () => {
        while (queue.length) {
            const w = queue.shift();
            try {
                const j = readRaw(String(w)) || (await getJson(`https://api.huaxu.app/servers/cn/warzone/${w}/16`));
                const wz = j?.data?.warzone;
                const zones = pickArea(wz || {});
                if (zones.length) {
                    out.set(w, {
                        week: w,
                        start: wz.start || null,
                        finish: wz.end || null,
                        zoneCount: zones.length,
                        zones
                    });
                } else {
                    out.set(w, { week: w, start: null, finish: null, zoneCount: 0, zones: [] });
                }
            } catch (e) {
                console.log(`\nw${w} 失败：${e.message}`);
            }
            done += 1;
            if (done % 10 === 0) process.stdout.write(`\r${done}/${weeks.length}`);
        }
    };
    await Promise.all(Array.from({ length: CONC }, worker));

    let data = [...out.values()].sort((a, b) => a.week - b.week);
    if (MERGE && fs.existsSync(OUT)) {
        try {
            const prev = JSON.parse(fs.readFileSync(OUT, 'utf8'));
            const merged = new Map(prev.map(d => [d.week, d]));
            for (const d of data) merged.set(d.week, d);
            data = [...merged.values()].sort((a, b) => a.week - b.week);
            console.log(`合并旧数据：${prev.length} 周 + 本次 ${out.size} 周 → ${data.length} 周`);
        } catch (e) {
            console.log(`合并跳过（读不到旧文件）：${e.message}`);
        }
    }
    fs.mkdirSync(OUT.replace(/\/[^/]+$/, ''), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(data));
    const empty = data.filter(d => !d.zones.length).length;
    const size = (fs.statSync(OUT).size / 1024).toFixed(0);
    console.log(`\n写入 ${OUT}：${data.length} 周（空 ${empty}），${size}KB`);
    if (data.length) console.log('最新周环境：', data[data.length - 1].zones.map(z => `${z.name}(${z.mech})`).join(' / '));
}

main().catch(e => { console.error(e); process.exit(1); });
