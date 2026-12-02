// 历史分数的存取层：云端是唯一事实来源，本地只做缓存与离线兜底。
// - 登录后：写盘 = 立刻 PUT 云端；PUT 失败进待上传队列，下次打开/登录时自动补传
// - 未登录：只读缓存（不写新记录）——UI 层已经拦住写入，这里再兜一层
// - 读：登录时以云端为准（auth.init 拉取后 setSyncStamp 重读）；未登录读缓存
import { auth, scoreCloudKey } from './auth.js';
import { SCORE_KINDS, MAX_KEEP, normalizeScores, toWeek } from '../utils/scores.js';

export { SCORE_KINDS } from '../utils/scores.js';

const PENDING_KEY = 'huaxu_scores_pending';

function readPending() {
    try {
        const raw = localStorage.getItem(PENDING_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr.filter(k => SCORE_KINDS[k]) : [];
    } catch {
        return [];
    }
}

function writePending(kinds) {
    try {
        const uniq = Array.from(new Set(kinds)).filter(k => SCORE_KINDS[k]);
        if (uniq.length) localStorage.setItem(PENDING_KEY, JSON.stringify(uniq));
        else localStorage.removeItem(PENDING_KEY);
    } catch { /* ignore */ }
}

function markPending(kind, on) {
    const set = new Set(readPending());
    if (on) set.add(kind);
    else set.delete(kind);
    writePending([...set]);
}

// 'cloud' 已入云端 / 'pending' 待上传 / 'local' 未登录只读缓存
export function syncState(kind) {
    if (typeof auth.isLoggedIn === 'function' && !auth.isLoggedIn()) return 'local';
    return readPending().includes(kind) ? 'pending' : 'cloud';
}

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
    if (!conf) return Promise.resolve(false);
    if (typeof auth.isLoggedIn !== 'function' || !auth.isLoggedIn()) {
        markPending(kind, true);
        return Promise.resolve(false);
    }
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
                // 云端按游戏 uid 分开存：wz_scores:46126488
                const rid = (data.find(r => r && r.roleId) || {}).roleId || (auth.getRole() || {}).roleId || '';
                lastResult = await auth.syncToCloud(scoreCloudKey(conf.cloudKey, rid), data, { allowShrink: job.allowShrink });
            } catch {
                lastResult = false;
            }
            markPending(kind, !lastResult);
        }
        inflight.delete(kind);
        return lastResult;
    };

    const task = drain();
    inflight.set(kind, task);
    return task;
}

// 登录后/启动时把离线期间攒下的写盘补传上去
export function flushPendingScores() {
    const kinds = readPending();
    if (!kinds.length) return Promise.resolve(true);
    if (typeof auth.isLoggedIn !== 'function' || !auth.isLoggedIn()) return Promise.resolve(false);
    return Promise.all(kinds.map(k => syncScores(k, readScores(k), { allowShrink: true })))
        .then(rs => rs.every(Boolean));
}
