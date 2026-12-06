import React, { useEffect, useMemo, useState } from 'react';
import Modal from './Modal.jsx';

/**
 * 区 × 机制 出现次数统计
 *
 * 口径（用户定义）：
 *   - 一条计数 = 某周某区 / 某条环境 + 该区机制，天气词条不参与统计
 *   - 熵钟异数本身不计：它内部带两个区（环境），两条各自与该区机制配对，各算一次
 *
 * 数据：public/data/wz-mech-weeks.json（由 scripts/build-wz-mech-weeks.mjs 生成）
 */

// 数据文件改版时递增版本号，避免浏览器/边缘缓存拿到旧结构
const DATA_VERSION = '3';
const DATA_URL = `/data/wz-mech-weeks.json?v=${DATA_VERSION}`;

const PRESETS = [
    { key: 'all', label: '全部' },
    { key: '13', label: '近 13 周' },
    { key: '26', label: '近 26 周' },
    { key: '52', label: '近 52 周' },
    { key: 'custom', label: '自定义' },
];

export default function MechStatsModal({ onClose }) {
    const [payload, setPayload] = useState(null);
    const [error, setError] = useState('');
    const [preset, setPreset] = useState('all');
    const [customFrom, setCustomFrom] = useState('');
    const [customTo, setCustomTo] = useState('');

    useEffect(() => {
        let alive = true;
        fetch(DATA_URL, { cache: 'no-store' })
            .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
            .then(json => {
                if (!alive) return;
                setPayload(json);
                setCustomFrom(String(json.from));
                setCustomTo(String(json.to));
            })
            .catch(e => { if (alive) setError(e.message || '加载失败'); });
        return () => { alive = false; };
    }, []);

    const weeks = payload ? payload.weeks : [];
    const latest = weeks.length ? weeks[weeks.length - 1].w : 0;

    const [from, to] = useMemo(() => {
        if (!weeks.length) return [0, 0];
        if (preset === 'all') return [weeks[0].w, latest];
        if (preset === 'custom') {
            const f = Number(customFrom);
            const t = Number(customTo);
            const lo = Number.isFinite(f) && f > 0 ? f : weeks[0].w;
            const hi = Number.isFinite(t) && t > 0 ? t : latest;
            return lo <= hi ? [lo, hi] : [hi, lo];
        }
        const span = Number(preset);
        return [Math.max(weeks[0].w, latest - span + 1), latest];
    }, [weeks, preset, customFrom, customTo, latest]);

    const stats = useMemo(() => {
        const rows = new Map();
        const zoneTotal = new Map();
        let samples = 0;
        let periods = 0;
        for (const wk of weeks) {
            if (wk.w < from || wk.w > to) continue;
            periods += 1;
            for (const z of wk.z) {
                // 防御旧版数据：旧结构里会把「熵钟异数」当成一个区，这里直接跳过
                if (z.n === '熵钟异数') continue;
                // 独立区与「熵钟异数内」的同一环境名分开计：熵钟异数本身不是区，它的两条环境才是
                const src = z.src === 'entropy' ? 'entropy' : 'standalone';
                samples += 1;
                const totalKey = `${z.n}|${src}`;
                zoneTotal.set(totalKey, (zoneTotal.get(totalKey) || 0) + 1);
                const key = `${z.n}|${z.m}|${src}`;
                const row = rows.get(key) || { zone: z.n, mech: z.m, src, count: 0, last: 0, first: 0 };
                row.count += 1;
                row.last = Math.max(row.last, wk.w);
                row.first = row.first ? Math.min(row.first, wk.w) : wk.w;
                rows.set(key, row);
            }
        }
        const list = [...rows.values()]
            .map(r => {
                const total = zoneTotal.get(`${r.zone}|${r.src}`) || 1;
                return { ...r, zoneTotal: total, rate: (r.count / total) * 100 };
            })
            .sort((a, b) => b.count - a.count || a.zone.localeCompare(b.zone) || a.src.localeCompare(b.src));
        return { list, samples, periods, zoneTotal };
    }, [weeks, from, to]);

    const max = stats.list.length ? stats.list[0].count : 1;

    return (
        <Modal title="区 × 机制 统计" sub={payload ? `第 ${from}–${to} 周 · ${stats.periods} 期` : '加载中'} onClose={onClose} wide>
            <div className="mech-stats">
                <div className="mech-stats-controls">
                    <div className="mech-stats-presets">
                        {PRESETS.map(p => (
                            <button
                                key={p.key}
                                className={`mech-stats-chip${preset === p.key ? ' active' : ''}`}
                                onClick={() => setPreset(p.key)}
                            >
                                {p.label}
                            </button>
                        ))}
                    </div>
                    {preset === 'custom' && (
                        <div className="mech-stats-range">
                            <input
                                type="number"
                                value={customFrom}
                                onChange={e => setCustomFrom(e.target.value)}
                                aria-label="起始周"
                            />
                            <span>—</span>
                            <input
                                type="number"
                                value={customTo}
                                onChange={e => setCustomTo(e.target.value)}
                                aria-label="结束周"
                            />
                        </div>
                    )}
                </div>

                {error && <div className="mech-stats-empty">统计文件加载失败：{error}</div>}
                {!error && !payload && <div className="mech-stats-empty">正在加载统计数据…</div>}
                {!error && payload && !stats.list.length && <div className="mech-stats-empty">该区间没有数据</div>}

                {!error && stats.list.length > 0 && (
                    <>
                        <div className="mech-stats-summary">
                            共 <b>{stats.list.length}</b> 种组合 · 计数 <b>{stats.samples}</b> 次 · 覆盖 <b>{stats.periods}</b> 期（每期 4 条：2 个独立区 + 熵钟异数内 2 个）
                        </div>
                        <div className="mech-stats-table">
                            <div className="mech-stats-row mech-stats-head">
                                <span>区 / 环境</span>
                                <span>机制</span>
                                <span>次数</span>
                                <span className="mech-stats-bar-col">占比</span>
                                <span className="mech-stats-src-col">来源</span>
                                <span>最近</span>
                            </div>
                            {stats.list.map(r => (
                                <div className="mech-stats-row" key={`${r.zone}-${r.mech}-${r.src}`}>
                                    <span className="mech-stats-zone">
                                        {r.zone}
                                        {r.src === 'entropy' && <em className="mech-stats-tag">熵钟内</em>}
                                    </span>
                                    <span className="mech-stats-mech">{r.mech}</span>
                                    <span className="mech-stats-count">{r.count}</span>
                                    <span className="mech-stats-bar-col">
                                        <i style={{ width: `${Math.max(4, (r.count / max) * 100)}%` }} />
                                        <em>{r.rate.toFixed(0)}%</em>
                                    </span>
                                    <span className="mech-stats-src-col">{r.src === 'entropy' ? '熵钟内' : '独立区'}</span>
                                    <span className="mech-stats-week">第{r.last}周</span>
                                </div>
                            ))}
                        </div>
                        <p className="mech-stats-foot">
                            计数口径：一条 = 某周某区 + 该区机制，天气词条不参与。熵钟异数本身不计数——它是变异区，里面含两个区（环境），这两个区各自与它的机制配对，各算一次，并在「区」末尾标「熵钟内」以区别于独立区。占比 = 次数 ÷ 该区（同来源）在区间内的总次数。
                        </p>
                    </>
                )}
            </div>
        </Modal>
    );
}
