// 生成「角色 id → 头像路径」索引：src/data/charIcons.js
// 数据来自 huaxu 榜单里每个角色的 icon 字段（image/rolecharacter/roleheadxxx），
// 抽样若干周 × 16 段位即可覆盖当前环境绝大多数机体（同一 id 的 icon 恒定）。
// 用法：node scripts/build-char-icons.mjs [--weeks 598,578,558,538,518,498,488] [--concurrency 6]
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';

const API = 'https://api.huaxu.app';
const args = process.argv.slice(2);
const getArg = (k, d) => {
    const i = args.indexOf(k);
    return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const weeks = getArg('--weeks', '598,588,578,568,558,548,538,528,518,508,498,488').split(',').map(Number);
const players = getArg('--players', '').split(',').filter(Boolean);
const concurrency = Number(getArg('--concurrency', '6'));

const map = new Map();
const noise = /^image\/(uiarena|ui|item|rolepartner\/pet)/;

function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.id && node.icon && typeof node.icon === 'string' && !noise.test(node.icon)) {
        const key = String(node.id);
        if (!map.has(key)) map.set(key, node.icon);
    }
    for (const v of Object.values(node)) walk(v);
}

// 本地已有的原始转储先扫一遍，省几个请求
for (const f of ['data/warzone-history.json', 'docs/perf/fixture-player-warzone.json', 'tmp/w549d14.json']) {
    if (!existsSync(f)) continue;
    try { walk(JSON.parse(readFileSync(f, 'utf8'))); } catch { /* 忽略 */ }
}
console.log(`本地转储已有 ${map.size} 个角色头像`);

async function fetchWeek(week, diff) {
    const url = `${API}/servers/cn/warzone/${week}/${diff}`;
    for (let i = 0; i < 3; i++) {
        try {
            const res = await fetch(url, {
                signal: AbortSignal.timeout(25000),
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36' },
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const json = await res.json();
            walk(json?.data?.rankings || []);
            return true;
        } catch (e) {
            if (i === 2) { console.warn(`  [w${week}/d${diff}] ${e.message}`); return false; }
            await new Promise(r => setTimeout(r, 800 * (i + 1)));
        }
    }
}

const tasks = [];
for (const week of weeks) for (let d = 1; d <= 16; d++) tasks.push([week, d]);
console.log(`开始抓取 ${tasks.length} 个组合…`);

// 顺带抓玩家个人历史：覆盖某些只在榜外/低段位出现过的机体
for (const pid of players) {
    try {
        const res = await fetch(`${API}/servers/cn/players/${pid}/warzone`, {
            signal: AbortSignal.timeout(45000),
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36' },
        });
        const json = await res.json();
        walk(json?.data?.rankings || []);
        console.log(`  玩家 ${pid} 历史已扫，累计 ${map.size} 个角色`);
    } catch (e) {
        console.warn(`  [player ${pid}] ${e.message}`);
    }
}

let done = 0;
async function worker() {
    while (tasks.length) {
        const [w, d] = tasks.shift();
        await fetchWeek(w, d);
        done++;
        if (done % 20 === 0) console.log(`  进度 ${done}，累计 ${map.size} 个角色`);
    }
}
await Promise.all(Array.from({ length: concurrency }, worker));

const sorted = Object.fromEntries([...map.entries()].sort((a, b) => Number(a[0]) - Number(b[0])));
mkdirSync('src/data', { recursive: true });
writeFileSync(
    'src/data/charIcons.js',
    `// 由 scripts/build-char-icons.mjs 生成，请勿手改。\n// 角色 id → 头像资源路径（配合 src/api/config.js 的 getImageUrl 使用）。\nexport const CHAR_ICONS = ${JSON.stringify(sorted, null, 4)};\n`
);
console.log(`完成：${Object.keys(sorted).length} 个角色头像 → src/data/charIcons.js`);
