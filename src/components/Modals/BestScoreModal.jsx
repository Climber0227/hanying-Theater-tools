import React, { useEffect, useMemo, useState } from 'react';
import Modal from './Modal.jsx';
import { CHAR_ICONS } from '../../data/charIcons.js';
import { getImageUrl } from '../../api/config.js';
import { mergeBestScores } from '../../utils/envLive.js';

/**
 * 最高分统计
 * 数据来自 public/data/wz-zone-best.json（脚本 scripts/build-wz-zone-best.mjs 生成）：
 * 每个「环境 × 机制」在 488 周以来的单区最高分，附周次 / 玩家 / 阵容。
 * 熵钟异数按 environment 下标拆成两个环境分别计数，不与同名普通区合并。
 */
export default function BestScoreModal({ onClose, onJumpWeek, live }) {
    const [rawPayload, setRawPayload] = useState(null);
    const [error, setError] = useState('');
    const [zoneSel, setZoneSel] = useState('all');
    const [mechSel, setMechSel] = useState('all');
    const [sortDir, setSortDir] = useState('desc');
    const [failed, setFailed] = useState(() => new Set()); // 加载失败的头像，退化成首字胶囊

    useEffect(() => {
        let alive = true;
        fetch('/data/wz-zone-best.json?v=1', { cache: 'no-store' })
            .then(r => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
            .then(j => { if (alive) setRawPayload(j); })
            .catch(e => { if (alive) setError(e.message); });
        return () => { alive = false; };
    }, []);

    const payload = useMemo(() => mergeBestScores(rawPayload, live), [rawPayload, live]);
    const rows = payload?.list || [];

    const zoneOptions = useMemo(
        () => [...new Set(rows.map(r => r.env))].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')),
        [rows]
    );
    const mechOptions = useMemo(
        () => [...new Set(rows.map(r => r.mech))].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')),
        [rows]
    );

    const view = useMemo(() => rows.filter(r => {
        if (zoneSel !== 'all' && r.env !== zoneSel) return false;
        if (mechSel !== 'all' && r.mech !== mechSel) return false;
        return true;
    }), [rows, zoneSel, mechSel]);

    const sorted = useMemo(() => {
        const list = [...view];
        list.sort((a, b) => (sortDir === 'asc' ? a.score - b.score : b.score - a.score));
        return list;
    }, [view, sortDir]);

    return (
        <Modal
            title="最高分统计"
            sub={payload ? `第 ${payload.weeks} 周 · ${payload.weekCount} 期 · ${payload.tierLabel}` : '加载中'}
            onClose={onClose}
            wide
        >
            <div className="mech-stats">
                <div className="mech-stats-filters">
                    <select className="mech-stats-select" value={zoneSel} onChange={e => setZoneSel(e.target.value)} aria-label="按区筛选">
                        <option value="all">全部区</option>
                        {zoneOptions.map(z => <option key={z} value={z}>{z}</option>)}
                    </select>
                    <select className="mech-stats-select" value={mechSel} onChange={e => setMechSel(e.target.value)} aria-label="按机制筛选">
                        <option value="all">全部机制</option>
                        {mechOptions.map(m => <option key={m} value={m}>{m}</option>)}
                    </select>
                    <select className="mech-stats-select" value={sortDir} onChange={e => setSortDir(e.target.value)} aria-label="排序方式">
                        <option value="desc">分数 ↓（高到低）</option>
                        <option value="asc">分数 ↑（低到高）</option>
                    </select>
                    {(zoneSel !== 'all' || mechSel !== 'all') && (
                        <button className="mech-stats-reset" onClick={() => { setZoneSel('all'); setMechSel('all'); }}>
                            清除筛选
                        </button>
                    )}
                </div>

                {error && <div className="mech-stats-empty">最高分数据加载失败：{error}</div>}
                {!error && !payload && <div className="mech-stats-empty">正在加载最高分数据…</div>}
                {payload && !rows.length && <div className="mech-stats-empty">没有最高分数据</div>}

                {payload && rows.length > 0 && (
                    <>
                        <div className="mech-stats-summary">
                            共 <b>{rows.length}</b> 个组合 · 覆盖 <b>{payload.weeks}</b> 周（{payload.weekCount} 期）· {payload.tierLabel}
                            {(zoneSel !== 'all' || mechSel !== 'all') && (
                                <span className="mech-stats-filtered"> · 当前筛选 <b>{view.length}</b> 个</span>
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
                            {sorted.map(r => (
                                <div className="mech-stats-row" key={r.env + '-' + r.mech}>
                                    <span className="mech-stats-zone">
                                        {r.env}
                                        {r.src === 'entropy' && <em className="mech-stats-now">熵钟</em>}
                                    </span>
                                    <span className="mech-stats-mech">{r.mech}</span>
                                    <span className="mech-stats-best-score">{r.score.toLocaleString('en-US')}</span>
                                    <span className="mech-best-week">
                                        {onJumpWeek ? (
                                            <button
                                                className="best-week-link"
                                                onClick={() => onJumpWeek(r.week)}
                                                title={`打开第 ${r.week} 周的传奇档榜单`}
                                            >
                                                第{r.week}周
                                            </button>
                                        ) : `第${r.week}周`}
                                    </span>
                                    <span className="mech-best-player-col">
                                        <b className="best-player-name">{r.player}</b>
                                        <span className="best-team-avatars">
                                            {(r.team || []).slice(0, 3).map((c, i) => {
                                                const icon = CHAR_ICONS[String(c.id)] || '';
                                                const label = `${c.name || ''}${c.grade ? ' · ' + c.grade : ''}`.trim();
                                                const src0 = icon && !String(icon).startsWith('http') ? getImageUrl(icon) : icon;
                                                if (!icon || failed.has(src0)) {
                                                    return (
                                                        <i className="best-team-avatar ph" key={i} title={label}>
                                                            {String(c.name || '?').slice(0, 1)}
                                                        </i>
                                                    );
                                                }
                                                return (
                                                    <img
                                                        key={i}
                                                        className="best-team-avatar"
                                                        src={src0}
                                                        alt={label}
                                                        title={label}
                                                        decoding="async"
                                                        onError={() => setFailed(prev => {
                                                            const next = new Set(prev);
                                                            next.add(src0);
                                                            return next;
                                                        })}
                                                    />
                                                );
                                            })}
                                        </span>
                                    </span>
                                </div>
                            ))}
                        </div>
                        {!view.length && <div className="mech-stats-empty">当前筛选下没有组合</div>}
                    </>
                )}
            </div>
        </Modal>
    );
}
