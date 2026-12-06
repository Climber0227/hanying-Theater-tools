import React, { useEffect, useMemo, useState } from 'react';
import Modal from './Modal.jsx';
import useMediaQuery, { MOBILE_QUERY } from '../../hooks/useMediaQuery.js';
import { weekWindow } from '../../utils/weekWindow.js';
import { CHAR_ICONS } from '../../data/charIcons.js';
import { getImageUrl } from '../../api/config.js';
import { mergeCurve } from '../../utils/envLive.js';

// 最高分用暖色，和蓝色均值拉开距离（灰蓝色太接近，看着像同一条线的两种深浅）
const MAX_COLOR = '#b07a12';

const fmtShort = v => {
    if (!Number.isFinite(v)) return '-';
    if (v >= 1e8) return (v / 1e8).toFixed(2) + ' 亿';
    if (v >= 1e4) return Math.round(v / 1e4).toLocaleString('en-US') + ' 万';
    return String(Math.round(v));
};

const fmtFull = v => (Number.isFinite(v) ? v.toLocaleString('en-US') : '-');

const dateOf = (week, side) => {
    const win = weekWindow(week);
    if (!win) return '';
    const d = new Date(side === 'finish' ? win.finish : win.start);
    const p = n => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}.${p(d.getUTCMonth() + 1)}.${p(d.getUTCDate())}`;
};

// 平滑贝塞尔路径（与玩家分数图同一套算法）
function smoothPath(points) {
    if (!points || points.length < 2) return '';
    let d = `M ${points[0].x},${points[0].y}`;
    for (let i = 1; i < points.length; i++) {
        const prev = points[i - 1];
        const curr = points[i];
        const next = points[i + 1];
        const cp1x = prev.x + (curr.x - prev.x) * 0.5;
        const cp1y = prev.y;
        const cp2x = curr.x - (next ? (next.x - curr.x) * 0.3 : 0);
        const cp2y = curr.y;
        d += ` C ${cp1x},${cp1y} ${cp2x},${cp2y} ${curr.x},${curr.y}`;
    }
    return d;
}

function Line({ pts, color, width, dash }) {
    if (pts.length < 2) return null;
    return (
        <path
            d={smoothPath(pts)}
            fill="none"
            stroke={color}
            strokeWidth={width}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={dash || undefined}
        />
    );
}

export default function EnvCurveModal({ onClose, initialEnv, initialMech, live }) {
    const narrow = useMediaQuery(MOBILE_QUERY);
    const [rawPayload, setRawPayload] = useState(null);
    const [error, setError] = useState('');
    const [env, setEnv] = useState(initialEnv || '');
    const [mech, setMech] = useState(initialMech || '');
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [hover, setHover] = useState(null);

    // 画布几何：手机上换成更瘦长的画布，避免曲线被压成一条细线
    const W = narrow ? 380 : 800;
    const H = narrow ? 300 : 340;
    const PAD_L = narrow ? 46 : 64;
    const PAD_R = narrow ? 12 : 16;
    const PAD_T = narrow ? 12 : 16;
    const PAD_B = narrow ? 30 : 34;

    useEffect(() => {
        let alive = true;
        fetch('/data/wz-env-curve.json?v=1', { cache: 'no-store' })
            .then(r => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
            .then(j => { if (alive) setRawPayload(j); })
            .catch(e => { if (alive) setError(e.message); });
        return () => { alive = false; };
    }, []);

    // 静态数据可能还没跑到本周，用排行榜页的实时数据补上（见 utils/envLive.js）
    const payload = useMemo(() => mergeCurve(rawPayload, live), [rawPayload, live]);

    // 组合按数据点数降序：默认打开就是曲线最完整的那一组
    const combos = useMemo(() => {
        if (!payload) return [];
        return Object.keys(payload.series)
            .map(k => {
                const [e, m] = k.split('|');
                return { key: k, env: e, mech: m, points: (payload.series[k] || []).length };
            })
            .sort((a, b) => b.points - a.points || a.env.localeCompare(b.env, 'zh-Hans-CN'));
    }, [payload]);

    const envOptions = useMemo(() => {
        const base = combos.filter(c => !mech || c.mech === mech).map(c => c.env);
        return [...new Set(base)].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    }, [combos, mech]);

    const mechOptions = useMemo(() => {
        const base = combos.filter(c => !env || c.env === env).map(c => c.mech);
        return [...new Set(base)].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    }, [combos, env]);

    useEffect(() => {
        if (!combos.length) return;
        const exists = combos.some(c => c.env === env && c.mech === mech);
        if (!exists) {
            const pick = combos.find(c => c.env === (initialEnv || '')) || combos[0];
            setEnv(pick.env);
            setMech(pick.mech);
        }
    }, [combos, env, mech, initialEnv]);

    const allPoints = useMemo(() => {
        if (!env || !mech) return [];
        return payload?.series[`${env}|${mech}`] || [];
    }, [payload, env, mech]);

    const range = useMemo(() => {
        if (!allPoints.length) return { min: '', max: '' };
        return { min: allPoints[0].w, max: allPoints[allPoints.length - 1].w };
    }, [allPoints]);

    const fromWeek = from === '' ? range.min : Number(from);
    const toWeek = to === '' ? range.max : Number(to);

    const points = useMemo(
        () => allPoints.filter(p => p.w >= fromWeek && p.w <= toWeek),
        [allPoints, fromWeek, toWeek]
    );

    const stats = useMemo(() => {
        if (points.length < 2) return null;
        const first = points[0];
        const last = points[points.length - 1];
        const avgRatio = last.avg / first.avg;
        const maxRatio = last.max / first.max;
        const weeksSpan = Math.max(1, last.w - first.w);
        const perWeek = Math.pow(avgRatio, 1 / weeksSpan) - 1;
        return { first, last, avgRatio, maxRatio, perWeek, count: points.length };
    }, [points]);

    const n = points.length;
    const values = points.flatMap(p => [p.avg, p.max]);
    const vMax = values.length ? Math.max(...values) : 1;
    const vMin = values.length ? Math.min(...values) : 0;
    const padV = (vMax - vMin) * 0.12 || vMax * 0.1 || 1;
    const lo = Math.max(0, vMin - padV);
    const hi = vMax + padV;

    const px = i => PAD_L + (n <= 1 ? 0 : (i / (n - 1)) * (W - PAD_L - PAD_R));
    const py = v => PAD_T + (1 - (v - lo) / (hi - lo || 1)) * (H - PAD_T - PAD_B);

    const avgPts = points.map((p, i) => ({ x: px(i), y: py(p.avg) }));
    const maxPts = points.map((p, i) => ({ x: px(i), y: py(p.max) }));
    const areaPath = avgPts.length >= 2
        ? `${smoothPath(avgPts)} L ${avgPts[avgPts.length - 1].x},${H - PAD_B} L ${avgPts[0].x},${H - PAD_B} Z`
        : '';

    const tickCount = narrow ? 3 : 4;
    const ticks = Array.from({ length: tickCount }, (_, i) => lo + ((hi - lo) * i) / (tickCount - 1));
    const every = Math.max(1, Math.ceil(n / (narrow ? 3 : 6)));

    const onMove = e => {
        if (!n) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const vx = ((e.clientX - rect.left) / rect.width) * W;
        const i = Math.round(((vx - PAD_L) / (W - PAD_L - PAD_R)) * (n - 1));
        if (i >= 0 && i < n) setHover(i);
        else setHover(null);
    };

    const tipW = narrow ? 168 : 198;
    const tipH = narrow ? 158 : 156;
    let tipX = 0;
    let tipY = 0;
    if (hover != null) {
        tipX = px(hover) + 10;
        tipY = py(points[hover].avg) - tipH - 10;
        if (tipX + tipW > W - 4) tipX = px(hover) - tipW - 10;
        if (tipX < 4) tipX = 4;
        if (tipY < 4) tipY = py(points[hover].avg) + 10;
    }

    const headRange = points.length
        ? `${dateOf(points[0].w, 'start')} — ${dateOf(points[n - 1].w, 'finish')}`
        : '';

    return (
        <Modal
            title="分数膨胀曲线"
            sub={payload ? `${payload.tierLabel} · 按周对比同一环境的单区分数` : '加载中'}
            onClose={onClose}
            wide
        >
            <div className="env-curve">
                <div className="mech-stats-filters env-curve-filters">
                    <select
                        className="mech-stats-select"
                        value={env}
                        onChange={e => setEnv(e.target.value)}
                        aria-label="选择区/环境"
                    >
                        {envOptions.map(x => <option key={x} value={x}>{x}</option>)}
                    </select>
                    <select
                        className="mech-stats-select"
                        value={mech}
                        onChange={e => setMech(e.target.value)}
                        aria-label="选择机制"
                    >
                        {mechOptions.map(x => <option key={x} value={x}>{x}</option>)}
                    </select>
                    <div className="env-curve-daterange">
                        <label className="env-curve-range">
                            起始周
                            <select
                                className="env-curve-week"
                                value={String(fromWeek)}
                                onChange={e => {
                                    const v = Number(e.target.value);
                                    setFrom(String(v));
                                    // 起点超过终点时把终点拉到同一天，避免出现倒挂区间
                                    if (!to || Number(to) < v) setTo(String(v));
                                }}
                            >
                                {allPoints.map(p => (
                                    <option key={p.w} value={p.w}>
                                        第{p.w}周 · {dateOf(p.w, 'start')}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <span className="env-curve-dash">—</span>
                        <label className="env-curve-range">
                            结束周
                            <select
                                className="env-curve-week"
                                value={String(toWeek)}
                                onChange={e => setTo(e.target.value)}
                            >
                                {allPoints.filter(p => p.w >= fromWeek).map(p => (
                                    <option key={p.w} value={p.w}>
                                        第{p.w}周 · {dateOf(p.w, 'finish')}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                    {(from !== '' || to !== '') && (
                        <button className="mech-stats-reset" onClick={() => { setFrom(''); setTo(''); }}>
                            恢复全程
                        </button>
                    )}
                </div>

                {error && <div className="mech-stats-empty">曲线数据加载失败：{error}</div>}
                {!error && !payload && <div className="mech-stats-empty">正在加载曲线数据…</div>}
                {payload && !allPoints.length && <div className="mech-stats-empty">该组合没有数据</div>}

                {payload && allPoints.length > 0 && (
                    <>
                        <div className="env-curve-summary">
                            <span className="env-curve-title">{env} · {mech}</span>
                            <span className="env-curve-chip">
                                区间 <b>第 {fromWeek}–{toWeek} 周</b>
                                <em>{headRange}</em>
                            </span>
                            {stats ? (
                                <>
                                    <span className="env-curve-chip">
                                        均值 <b>{fmtShort(stats.first.avg)}</b> → <b>{fmtShort(stats.last.avg)}</b>
                                        <em>膨胀比 ×{stats.avgRatio.toFixed(2)}</em>
                                    </span>
                                    <span className="env-curve-chip">
                                        最高分 <b>{fmtShort(stats.first.max)}</b> → <b>{fmtShort(stats.last.max)}</b>
                                        <em>×{stats.maxRatio.toFixed(2)}</em>
                                    </span>
                                    <span className="env-curve-chip">
                                        覆盖 <b>{stats.count}</b> 周
                                        <em>周均 {stats.perWeek >= 0 ? '+' : ''}{(stats.perWeek * 100).toFixed(1)}%</em>
                                    </span>
                                </>
                            ) : (
                                <span className="env-curve-chip">
                                    区间内只有 {points.length} 个有数据的周，算不出膨胀比
                                </span>
                            )}
                        </div>

                        {stats && (
                            <div className="curve-chart">
                                <div className="curve-chart-title">
                                    <span>{env} · {mech} 分数曲线</span>
                                    {!narrow && <span className="curve-range">{headRange}</span>}
                                </div>
                                <div className="chart-legend">
                                    <span className="chart-legend-item">
                                        <span className="chart-legend-dot" style={{ background: 'var(--accent)' }} />
                                        top100 均值{narrow ? '' : '（末周）'}
                                        <b className="chart-legend-value">{fmtShort(points[n - 1].avg)}</b>
                                    </span>
                                    <span className="chart-legend-item">
                                        <span className="chart-legend-dot" style={{ background: MAX_COLOR }} />
                                        最高分{narrow ? '' : '（末周）'}
                                        <b className="chart-legend-value">{fmtShort(points[n - 1].max)}</b>
                                    </span>
                                </div>
                                <svg
                                    viewBox={`0 0 ${W} ${H}`}
                                    className="env-curve-svg"
                                    onMouseMove={onMove}
                                    onMouseLeave={() => setHover(null)}
                                    onTouchStart={e => {
                                        const t = e.touches[0];
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        const vx = ((t.clientX - rect.left) / rect.width) * W;
                                        const i = Math.round(((vx - PAD_L) / (W - PAD_L - PAD_R)) * (n - 1));
                                        if (i >= 0 && i < n) setHover(i);
                                    }}
                                >
                                    <defs>
                                        <linearGradient id="envCurveFill" x1="0" y1="0" x2="0" y2="1">
                                            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
                                            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
                                        </linearGradient>
                                    </defs>

                                    {ticks.map((t, i) => (
                                        <g key={i}>
                                            <line
                                                x1={PAD_L} x2={W - PAD_R}
                                                y1={py(t)} y2={py(t)}
                                                stroke="var(--line-soft)" strokeWidth="1"
                                            />
                                            <text
                                                x={PAD_L - 8}
                                                y={py(t) + 4}
                                                textAnchor="end"
                                                className="env-curve-axis-label"
                                            >
                                                {fmtShort(t)}
                                            </text>
                                        </g>
                                    ))}

                                    {areaPath && <path d={areaPath} fill="url(#envCurveFill)" />}
                                    <Line pts={maxPts} color={MAX_COLOR} width={1.8} dash="5 4" />
                                    <Line pts={avgPts} color="var(--accent)" width={2.4} />

                                    {avgPts.map((p, i) => (
                                        <circle key={i} cx={p.x} cy={p.y} r={n > 40 ? 1.6 : 2.6} fill="var(--accent)" />
                                    ))}

                                    {hover != null && (
                                        <line
                                            x1={px(hover)} x2={px(hover)}
                                            y1={PAD_T} y2={H - PAD_B}
                                            stroke="var(--line-strong)" strokeWidth="1" strokeDasharray="3 3"
                                        />
                                    )}

                                    {points.map((p, i) => {
                                        if (i % every !== 0 && i !== n - 1) return null;
                                        // 和末尾刻度太近就丢掉，避免「第570周」和「第576周」叠字
                                        if (i !== n - 1 && px(i) > px(n - 1) - (narrow ? 46 : 56)) return null;
                                        return (
                                            <text
                                                key={'x' + p.w}
                                                x={px(i)} y={H - PAD_B + 16}
                                                textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}
                                                className="env-curve-axis-label"
                                            >
                                                第{p.w}周
                                            </text>
                                        );
                                    })}

                                    {hover != null && (
                                        <foreignObject x={tipX} y={tipY} width={tipW} height={tipH}>
                                            <div className="env-tip">
                                                <div className="env-tip-title">
                                                    第 {points[hover].w} 周 · {dateOf(points[hover].w, 'start')}
                                                </div>
                                                <div className="env-tip-line">
                                                    <span className="env-tip-key">均值</span>
                                                    <b className="env-tip-avg">{fmtFull(points[hover].avg)}</b>
                                                </div>
                                                <div className="env-tip-line">
                                                    <span className="env-tip-key">上榜</span>
                                                    <span className="env-tip-plain">{points[hover].n} 人</span>
                                                </div>
                                                <div className="env-tip-sep" />
                                                <div className="env-tip-line">
                                                    <span className="env-tip-key">最高分</span>
                                                    <b className="env-tip-max">{fmtFull(points[hover].max)}</b>
                                                </div>
                                                <div className="env-tip-player">
                                                    <span className="env-tip-player-name" title={points[hover].player}>
                                                        {points[hover].player}
                                                    </span>
                                                </div>
                                                <div className="env-tip-team">
                                                    {(points[hover].team || []).slice(0, 3).map((c, i) => {
                                                        const icon = CHAR_ICONS[String(c.id)] || '';
                                                        const src0 = icon && !String(icon).startsWith('http')
                                                            ? getImageUrl(icon)
                                                            : icon;
                                                        const remote = icon && !String(icon).startsWith('http')
                                                            ? `https://assets.huaxu.app/cn/${icon}.webp`
                                                            : '';
                                                        const label = `${c.name || ''}${c.grade ? ' · ' + c.grade : ''}`.trim();
                                                        return (
                                                            <span className="env-tip-member" key={i} title={label}>
                                                                <i className="env-tip-av">
                                                                    <i className="env-tip-av-ph">{String(c.name || '?').slice(0, 1)}</i>
                                                                    {src0 && (
                                                                        <img
                                                                            src={src0}
                                                                            alt={label}
                                                                            decoding="async"
                                                                            data-remote={remote}
                                                                            onError={e => {
                                                                                const img = e.currentTarget;
                                                                                const r = img.dataset.remote;
                                                                                if (r && img.src !== r) {
                                                                                    img.dataset.remote = '';
                                                                                    img.src = r;
                                                                                    return;
                                                                                }
                                                                                img.classList.add('dead');
                                                                            }}
                                                                        />
                                                                    )}
                                                                </i>
                                                                <b className="env-tip-mname">{c.name}</b>
                                                            </span>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        </foreignObject>
                                    )}
                                </svg>
                                <div className="curve-chart-axis">
                                    <span>{dateOf(points[0].w, 'start')}</span>
                                    <span>{dateOf(points[n - 1].w, 'finish')}</span>
                                </div>
                            </div>
                        )}
                    </>
                )}
            </div>
        </Modal>
    );
}
