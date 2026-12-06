import React from 'react';
import { weekWindow } from '../../utils/weekWindow.js';

const p2 = n => String(n).padStart(2, '0');

// 第 599 周 → 2026.11.29 — 12.06（跨年时两端都带年份）
function rangeLabel(week) {
    const win = weekWindow(week);
    if (!win) return '';
    const s = new Date(win.start);
    const f = new Date(win.finish);
    const md = d => `${p2(d.getUTCMonth() + 1)}.${p2(d.getUTCDate())}`;
    const y1 = s.getUTCFullYear();
    const y2 = f.getUTCFullYear();
    return y1 === y2 ? `${y1}.${md(s)} — ${md(f)}` : `${y1}.${md(s)} — ${y2}.${md(f)}`;
}

// 周选择（难度已移到页头分段控件）
export default function RankingControls({ week, setWeek, weekOptions }) {
    const weeks = [];
    if (weekOptions.min != null && weekOptions.max != null) {
        for (let w = weekOptions.max; w >= weekOptions.min; w--) {
            weeks.push(w);
        }
    }

    return (
        <select
            className="week-select"
            value={week == null ? '' : String(week)}
            onChange={e => setWeek(e.target.value === '' ? null : parseInt(e.target.value))}
            aria-label="选择周"
        >
            <option value="">本周</option>
            {weeks.map(w => (
                <option key={w} value={w}>第 {w} 周 · {rangeLabel(w)}</option>
            ))}
        </select>
    );
}
