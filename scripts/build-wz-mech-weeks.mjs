#!/usr/bin/env node
/**
 * 从 public/data/wz-env.json 生成「环境 + 机制」统计用的精简数据
 *
 * 计数单元 = 一个区当期的每一条环境（buff）+ 该区机制：
 *   - 基础区：1 条环境（就是区名本身）→ 每周 1 次
 *   - 熵钟异数：2 条环境（如 衍射空洞 / 晦色渊隙）→ 每周 2 次，且不再以「熵钟异数」为名计数
 *
 * 输出 public/data/wz-mech-weeks.json：
 *   { generated, from, to, weeks: [{ w, z: [{ n: 环境名, m: 机制, z: 所属区, src: 'standalone'|'entropy' }] }] }
 */
import fs from 'node:fs';

const SRC = 'public/data/wz-env.json';
const OUT = 'public/data/wz-mech-weeks.json';

const all = JSON.parse(fs.readFileSync(SRC, 'utf8'));

const weeks = all
    .filter(w => w && Array.isArray(w.zones) && w.zones.length)
    .map(w => {
        const units = [];
        for (const zone of w.zones) {
            const mech = zone.mech || '(无机制)';
            const buffs = (zone.buffs && zone.buffs.length ? zone.buffs : [zone.name]).filter(Boolean);
            for (const buff of buffs) {
                // src：standalone = 独立区（buff 就是区名）；entropy = 熵钟异数内部的环境条目
                units.push({ n: buff, m: mech, z: zone.name, src: zone.name === '熵钟异数' ? 'entropy' : 'standalone' });
            }
        }
        return { w: w.week, z: units };
    })
    .sort((a, b) => a.w - b.w);

if (!weeks.length) {
    console.error('没有可用数据');
    process.exit(1);
}

const payload = {
    generated: new Date().toISOString(),
    from: weeks[0].w,
    to: weeks[weeks.length - 1].w,
    unit: '环境（buff）+ 机制',
    weeks,
};

fs.writeFileSync(OUT, JSON.stringify(payload));
const kb = (fs.statSync(OUT).size / 1024).toFixed(1);
const sample = weeks[weeks.length - 1];
console.log(`${OUT}：${weeks.length} 期（第 ${payload.from}–${payload.to} 周），${kb} KB`);
console.log(`最新一期 ${sample.w}：${sample.z.map(u => `${u.n}+${u.m}（${u.src === 'entropy' ? '熵钟内' : '独立区'}）`).join(' / ')}`);
