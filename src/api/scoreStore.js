// 历史分数的本地/云端统一存取层（依赖 auth 上报，纯函数在 utils/scores.js）
import { auth } from './auth.js';
import { SCORE_KINDS, MAX_KEEP, normalizeScores, toWeek } from '../utils/scores.js';

export { SCORE_KINDS } from '../utils/scores.js';

export function readScores(kind) {
    const conf = SCORE_KINDS[kind];
    if (!conf) return [];
    try {
        const raw = localStorage.getItem(conf.storageKey);
        if (!raw) return [];
        return normalizeScores(JSON.parse(raw));
    } catch {
        return [];
    }
}

// 读-合并-写：任何一次写盘都不会再丢掉磁盘上已有的周（多个 effect 并发也不会互相覆盖）
// merge:false 用于删除——删除必须真的从磁盘消失，不能再被合并回来
export function writeScores(kind, next, { sync = true, merge = true, roleId = '' } = {}) {
    const conf = SCORE_KINDS[kind];
    if (!conf) return [];
    const ctx = roleId ? { roleId } : {};
    const merged = merge
        ? normalizeScores([...normalizeScores(next, ctx), ...readScores(kind)], ctx).slice(0, MAX_KEEP)
        : normalizeScores(next, ctx).slice(0, MAX_KEEP);
    try {
        localStorage.setItem(conf.storageKey, JSON.stringify(merged));
    } catch { /* 配额满等极端情况：不崩即可 */ }
    if (sync) syncScores(kind, merged);
    return merged;
}

// 单条删除：week 可能是字符串也可能是数字，统一按字符串比较
// 删除要同步到云端并允许「变短」（否则服务端合并会把这条周又带回来）
export function removeScore(kind, week) {
    const conf = SCORE_KINDS[kind];
    if (!conf) return [];
    const w = toWeek(week);
    const next = writeScores(kind, readScores(kind).filter(s => s.week !== w), { merge: false, sync: false });
    syncScores(kind, next, { allowShrink: true });
    return next;
}

// 云端上传：同一 kind 同一时刻只跑一个请求，期间的新数据只保留最后一份，跑完再补发一次
const inflight = new Map();
const queued = new Map();
export function syncScores(kind, list, { allowShrink = false } = {}) {
    const conf = SCORE_KINDS[kind];
    if (!conf || typeof auth.isLoggedIn !== 'function' || !auth.isLoggedIn()) return Promise.resolve(false);
    const prevJob = queued.get(kind);
    queued.set(kind, { list, allowShrink: allowShrink || !!prevJob });
    if (inflight.has(kind)) return inflight.get(kind);

    const drain = async () => {
        let lastResult = false;
        while (queued.has(kind)) {
            const job = queued.get(kind);
            queued.delete(kind);
            const data = Array.isArray(job.list) ? job.list : readScores(kind);
            try {
                lastResult = await auth.syncToCloud(conf.cloudKey, data, { allowShrink: job.allowShrink });
            } catch {
                lastResult = false;
            }
        }
        inflight.delete(kind);
        return lastResult;
    };

    const task = drain();
    inflight.set(kind, task);
    return task;
}