// 战区周窗口：用于判断「这周结算了没有」（结算后快照只读）
// 基准：第 599 周 = 2026-11-29T21:00Z 开 / 2026-12-06T10:00Z 结（实测自源站 warzone.start/finish）
export const WZ_BASE_WEEK = 599;
const BASE_START = Date.parse('2026-11-29T21:00:00Z');
const BASE_FINISH = Date.parse('2026-12-06T10:00:00Z');
const WEEK_MS = 7 * 24 * 3600 * 1000;

export function weekWindow(week) {
    const w = Number(week);
    if (!Number.isFinite(w)) return null;
    const delta = (w - WZ_BASE_WEEK) * WEEK_MS;
    return { start: BASE_START + delta, finish: BASE_FINISH + delta };
}

// 结算后（含 1 小时缓冲）就不该再被新快照改动
export function isWeekSettled(week, now = Date.now()) {
    const win = weekWindow(week);
    return !!win && now > win.finish + 3600 * 1000;
}

export function weekOfNow(now = Date.now()) {
    return WZ_BASE_WEEK + Math.floor((now - BASE_START) / WEEK_MS);
}
