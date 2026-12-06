#!/usr/bin/env node
/**
 * 从 public/data/wz-env.json 生成「区 + 机制」统计用的精简数据
 *
 * 输出 public/data/wz-mech-weeks.json：
 *   { generated, from, to, weeks: [{ w, z: [{ n: 区名, m: 机制, c: 该区当期环境条目数 }] }] }
 *
 * c 用来支持「熵钟异数按 2 次计」的口径：熵钟异数每周带 2 条环境，其余 6 区各 1 条。
 */
import fs from 'node:fs';

const SRC = 'public/data/wz-env.json';
const OUT = 'public/data/wz-mech-weeks.json';

const all = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const weeks = all
    .filter(w => w && Array.isArray(w.zones) && w.zones.length)
    .map(w => ({
        w: w.week,
        z: w.zones.map(z => ({
            n: z.name,
            m: z.mech || '(无机制)',
            c: Math.max(1, (z.weathers && z.weathers.length) || 1),
        })),
    }))
    .sort((a, b) => a.w - b.w);

if (!weeks.length) {
    console.error('没有可用数据');
    process.exit(1);
}

const payload = {
    generated: new Date().toISOString(),
    from: weeks[0].w,
    to: weeks[weeks.length - 1].w,
    weeks,
};

fs.writeFileSync(OUT, JSON.stringify(payload));
const kb = (fs.statSync(OUT).size / 1024).toFixed(1);
console.log(`${OUT}：${weeks.length} 期（第 ${payload.from}–${payload.to} 周），${kb} KB`);
