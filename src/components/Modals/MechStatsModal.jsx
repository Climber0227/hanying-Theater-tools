import React, { useEffect, useMemo, useState } from 'react';
import Modal from './Modal.jsx';
import { weekWindow } from '../../utils/weekWindow.js';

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
                // 熵钟异数内部的两个区直接并进同名区累加（暗影深林 + 困兽 = 独立区 + 熵钟内）
                samples += 1;
                zoneTotal.set(z.n, (zoneTotal.get(z.n) || 0) + 1);
                const key = `${z.n}|${z.m}`;
                const row = rows.get(key) || { zone: z.n, mech: z.m, count: 0, standalone: 0, inner: 0, last: 0, first: 0 };
                row.count += 1;
                if (z.src === 'entropy') row.inner += 1; else row.standalone += 1;
                row.last = Math.max(row.last, wk.w);
                row.first = row.first ? Math.min(row.first, wk.w) : wk.w;
                rows.set(key, row);
            }
        }
        const list = [...rows.values()]
            .map(r => {
                const total = zoneTotal.get(r.zone) || 1;
                return { ...r, zoneTotal: total, rate: (r.count / total) * 100 };
            })
            .sort((a, b) => b.count - a.count || a.zone.localeCompare(b.zone));
        return { list, samples, periods, zoneTotal };
    }, [weeks, from, to]);


    const [onlyNow, setOnlyNow] = useState(false);
    const [zoneSel, setZoneSel] = useState('all');
    const [mechSel, setMechSel] = useState('all');
    const [sortDir, setSortDir] = useState('desc'); // desc = 次数多→少，asc = 少→多
    const [mode, setMode] = useState('count'); // count = 出现次数，best = 历史最高分
    const [best, setBest] = useState(null); // { payload, error }

    useEffect(() => {
        if (mode !== 'best' || best) return;
        let alive = true;
        fetch('/data/wz-zone-best.json?v=1', { cache: 'no-store' })
            .then(r => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
            .then(j => { if (alive) setBest({ payload: j, error: '' }); })
            .catch(e => { if (alive) setBest({ payload: null, error: e.message }); });
        return () => { alive = false; };
    }, [mode, best]);

    const bestRows = best?.payload?.list || [];
    const bestZoneOptions = useMemo(() => [...new Set(bestRows.map(r => r.env))].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')), [bestRows]);
    const bestMechOptions = useMemo(() => [...new Set(bestRows.map(r => r.mech))].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')), [bestRows]);
    const bestView = useMemo(() => bestRows.filter(r => {
        if (zoneSel !== 'all' && r.env !== zoneSel) return false;
        if (mechSel !== 'all' && r.mech !== mechSel) return false;
        return true;
    }), [bestRows, zoneSel, mechSel]);
    const bestSorted = useMemo(() => {
        const list = [...bestView];
        list.sort((a, b) => (sortDir === 'asc' ? a.score - b.score : b.score - a.score));
        return list;
    }, [bestView, sortDir]);

    // 本周 = 数据里的最新一期（当前进行中的周）
    const currentWeek = weeks.length ? weeks[weeks.length - 1] : null;
    const nowKeys = useMemo(() => {
        const set = new Set();
        if (currentWeek) for (const u of currentWeek.z) set.add(`${u.n}|${u.m}`);
        return set;
    }, [currentWeek]);

    const zoneOptions = useMemo(() => {
        const set = new Set();
        for (const r of stats.list) set.add(r.zone);
        return [...set].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    }, [stats.list]);

    const mechOptions = useMemo(() => {
        const set = new Set();
        for (const r of stats.list) set.add(r.mech);
        return [...set].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    }, [stats.list]);

    const view = useMemo(() => stats.list.filter(r => {
        if (onlyNow && !nowKeys.has(`${r.zone}|${r.mech}`)) return false;
        if (zoneSel !== 'all' && r.zone !== zoneSel) return false;
        if (mechSel !== 'all' && r.mech !== mechSel) return false;
        return true;
    }), [stats.list, onlyNow, zoneSel, mechSel, nowKeys]);

    const filtered = view.length !== stats.list.length;
    const viewTotal = view.reduce((sum, r) => sum + r.count, 0);
    const maxView = view.reduce((m, r) => Math.max(m, r.count), 1);

    // 具体日期区间（与页头一致，用 UTC 日期，避免跨时区差一天）
    const rangeLabel = useMemo(() => {
        const a = weekWindow(from);
        const b = weekWindow(to);
        if (!a || !b) return '';
        const fmt = ts => {
            const d = new Date(ts);
            const p = n => String(n).padStart(2, '0');
            return `${d.getUTCFullYear()}.${p(d.getUTCMonth() + 1)}.${p(d.getUTCDate())}`;
        };
        return `${fmt(a.start)} — ${fmt(b.finish)}`;
    }, [from, to]);

    const sortedView = useMemo(() => {
        const list = [...view];
        list.sort((a, b) => (sortDir === 'asc' ? a.count - b.count : b.count - a.count)
            || a.zone.localeCompare(b.zone, 'zh-Hans-CN')
            || a.mech.localeCompare(b.mech, 'zh-Hans-CN'));
        return list;
    }, [view, sortDir]);

    return (
        <Modal
            title="环境统计"
            sub={payload ? `第 ${from}–${to} 周 · ${rangeLabel} · ${stats.periods} 期` : '加载中'}
            onClose={onClose}
            wide
        >
            <div className="mech-stats">
                <div className="mech-stats-mode">
                    <span className="mech-stats-mode-label">看什么</span>
                    <button className={'mech-stats-chip' + (mode === 'count' ? ' active' : '')} onClick={() => setMode('count')}>出现次数</button>
                    <button className={'mech-stats-chip' + (mode === 'best' ? ' active' : '')} onClick={() => setMode('best')}>历史最高分</button>
                </div>
                {mode === 'count' && (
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
                )}

                <div className="mech-stats-filters">
                    {mode === 'count' && (
                        <button
                            className={'mech-stats-chip' + (onlyNow ? ' active' : '')}
                            onClick={() => setOnlyNow(v => !v)}
                            title={'只看第 ' + (currentWeek ? currentWeek.w : '-') + ' 周出现的组合'}
                        >
                            只看本周（第{currentWeek ? currentWeek.w : '-'}周）
                        </button>
                    )}
                    <select className="mech-stats-select" value={zoneSel} onChange={e => setZoneSel(e.target.value)} aria-label="按区筛选">
                        <option value="all">全部区</option>
                        {(mode === 'best' ? bestZoneOptions : zoneOptions).map(z => <option key={z} value={z}>{z}</option>)}
                    </select>
                    <select className="mech-stats-select" value={mechSel} onChange={e => setMechSel(e.target.value)} aria-label="按机制筛选">
                        <option value="all">全部机制</option>
                        {(mode === 'best' ? bestMechOptions : mechOptions).map(m => <option key={m} value={m}>{m}</option>)}
                    </select>
                    <select className="mech-stats-select" value={sortDir} onChange={e => setSortDir(e.target.value)} aria-label="排序方式">
                        <option value="desc">{mode === 'best' ? '分数 ↓（高到低）' : '次数 ↓（多到少）'}</option>
                        <option value="asc">{mode === 'best' ? '分数 ↑（低到高）' : '次数 ↑（少到多）'}</option>
                    </select>
                    {(onlyNow || zoneSel !== 'all' || mechSel !== 'all') && (
                        <button
                            className="mech-stats-reset"
                            onClick={() => { setOnlyNow(false); setZoneSel('all'); setMechSel('all'); }}
                        >
                            清除筛选
                        </button>
                    )}
                </div>

                {mode === 'count' && error && <div className="mech-stats-empty">统计文件加载失败：{error}</div>}
                {mode === 'count' && !error && !payload && <div className="mech-stats-empty">正在加载统计数据…</div>}
                {mode === 'count' && !error && payload && !stats.list.length && <div className="mech-stats-empty">该区间没有数据</div>}
                {mode === 'best' && best?.error && <div className="mech-stats-empty">最高分数据加载失败：{best.error}</div>}
                {mode === 'best' && !best && <div className="mech-stats-empty">正在加载最高分数据…</div>}
                {mode === 'best' && best?.payload && !bestRows.length && <div className="mech-stats-empty">没有最高分数据</div>}

                {mode === 'count' && !error && stats.list.length > 0 && (
                    <>
                        <div className="mech-stats-summary">
                            共 <b>{stats.list.length}</b> 种组合 · 计数 <b>{stats.samples}</b> 次 · 覆盖 <b>{stats.periods}</b> 期（每期 4 条：2 个独立区 + 熵钟异数内 2 个）
                            {filtered && (
                                <span className="mech-stats-filtered">
                                    {' '}· 当前筛选 <b>{view.length}</b> 种 · 合计 <b>{viewTotal}</b> 次
                                </span>
                            )}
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
                            {sortedView.map(r => (
                                <div className="mech-stats-row" key={`${r.zone}-${r.mech}`}>
                                    <span className="mech-stats-zone">
                                        {r.zone}
                                        {nowKeys.has(`${r.zone}|${r.mech}`) && <em className="mech-stats-now">本周</em>}
                                    </span>
                                    <span className="mech-stats-mech">{r.mech}</span>
                                    <span className="mech-stats-count">{r.count}</span>
                                    <span className="mech-stats-bar-col">
                                        <i style={{ width: `${Math.max(4, (r.count / maxView) * 100)}%` }} />
                                        <em>{r.rate.toFixed(0)}%</em>
                                    </span>
                                    <span className="mech-stats-src-col">
                                        {r.standalone > 0 && r.inner > 0
                                            ? `独立${r.standalone}·熵钟${r.inner}`
                                            : r.inner > 0 ? '熵钟内' : '独立区'}
                                    </span>
                                    <span className="mech-stats-week">第{r.last}周</span>
                                </div>
                            ))}
                        </div>
                        {!view.length && <div className="mech-stats-empty">当前筛选下没有组合</div>}
                    </>
                )}

                {mode === 'best' && best?.payload && bestRows.length > 0 && (
                    <>
                        <div className="mech-stats-summary">
                            共 <b>{bestRows.length}</b> 个组合 · 覆盖 <b>{best.payload.weeks}</b> 周（{best.payload.weekCount} 期）· {best.payload.tierLabel}
                            {(zoneSel !== 'all' || mechSel !== 'all') && (
                                <span className="mech-stats-filtered"> · 当前筛选 <b>{bestView.length}</b> 个</span>
                            )}
                        </div>
                        <div className="mech-stats-table mech-stats-table-best">
                            <div className="mech-stats-row mech-stats-head">
                                <span>区 / 环境</span>
                                <span>机制</span>
                                <span>最高分</span>
                                <span className="mech-best-week-col">周次</span>
                                <span className="mech-best-player-col">玩家（阵容）</span>
                            </div>
                            {bestSorted.map(r => (
                                <div className="mech-stats-row" key={r.env + '-' + r.mech}>
                                    <span className="mech-stats-zone">
                                        {r.env}
                                        {r.src === 'entropy' && <em className="mech-stats-now">熵钟</em>}
                                    </span>
                                    <span className="mech-stats-mech">{r.mech}</span>
                                    <span className="mech-stats-best-score">{r.score.toLocaleString('en-US')}</span>
                                    <span className="mech-best-week">第{r.week}周</span>
                                    <span className="mech-best-player-col">
                                        {r.player}
                                        <em className="mech-best-team">{(r.team || []).map(t => t.name).join(' / ')}</em>
                                    </span>
                                </div>
                            ))}
                        </div>
                    </>
                )}
            </div>
        </Modal>
    );
}
