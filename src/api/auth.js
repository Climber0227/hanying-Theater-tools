// 用户认证模块（迁移自 js/auth.js）
import { mergeScores } from '../utils/scores.js';

const AUTH_TOKEN_KEY = 'huaxu_auth_token';
// 本地分数归属哪个账号：换号登录时不能把上一个人的历史带进新账号
const SCORES_OWNER_KEY = 'huaxu_scores_owner';
// 分数云端键：wz_scores:46126488（按游戏 uid 分开存），无后缀的是历史整包数据
const SCORE_CLOUD_RE = /^(wz|ppc)_scores(?::(\d{4,12}))?$/;
const SCORE_KINDS_OF_CLOUD = { wz_scores: 'wz_scores', ppc_scores: 'ppc_scores' };
export function scoreCloudKey(cloudKey, roleId) {
    const rid = roleId == null ? '' : String(roleId);
    return rid && /^\d{4,12}$/.test(rid) ? `${cloudKey}:${rid}` : cloudKey;
}
export function parseScoreCloudKey(key) {
    const m = typeof key === 'string' ? key.match(SCORE_CLOUD_RE) : null;
    return m ? { cloudKey: `${m[1]}_scores`, roleId: m[2] || '' } : null;
}
// 每个账号私有的本地键：换号时必须清掉（分数 + 库街区 uid + 同步快照）
const SCORE_LOCAL_KEYS = [
    'my_wz_scores', 'my_ppc_scores', 'my_wz_today_samples', 'my_wz_last_sync',
    'huaxu_role_id', 'huaxu_role_server', 'huaxu_role_name'
];
const AUTH_PLAYER_ID_KEY = 'huaxu_auth_player_id';
const AUTH_PLAYER_NAME_KEY = 'huaxu_auth_player_name';

const IS_WEB = true;
const IS_LOCAL = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
const AUTH_API = IS_WEB && !IS_LOCAL ? '/api/auth' : '';
const USER_DATA_API = IS_WEB && !IS_LOCAL ? '/api/user-data' : '';

const STORAGE_KEYS = {
    bind: 'player_bind',
    history: 'player_search_history',
    follows: 'player_follows',
    wz_scores: 'my_wz_scores',
    ppc_scores: 'my_ppc_scores',
    kuro_token: 'kurobbs_token',
    kuro_phone: 'kurobbs_phone',
    role_id: 'huaxu_role_id',
    role_server: 'huaxu_role_server',
    role_name: 'huaxu_role_name'
};

// 纯字符串字段（非 JSON 结构），云端存取不做 JSON 包装
const STRING_KEYS = new Set(['kuro_token', 'kuro_phone', 'role_id', 'role_server', 'role_name']);

// 登录自动推送排除库街区绑定（绑定归属由主动绑定动作决定，防止换账号串号）
// 登录时整包推送要跳过的键：手机号属于隐私，只在绑定/登录那一刻单条上传
// kuro_token 不再排除：定时任务每天 18:30 要用它去库街区拉分，服务端必须有
const PUSH_EXCLUDE = new Set(['kuro_phone']);

export const auth = {
    token: null,
    playerId: null,
    playerName: null,

    isLoggedIn() {
        return !!this.token;
    },

    // 多个组件都会调 init()，这里做单例：一次页面生命周期内只跑一次，
    // 并且云端数据只拉一次（原来 init 拉一次 + _pullFromCloud 又拉一次）
    async init() {
        if (this._initPromise) return this._initPromise;
        this._initPromise = (async () => {
            this.token = localStorage.getItem(AUTH_TOKEN_KEY);
            this.playerId = localStorage.getItem(AUTH_PLAYER_ID_KEY);
            this.playerName = localStorage.getItem(AUTH_PLAYER_NAME_KEY);
            if (this.token && USER_DATA_API) {
                try {
                    const resp = await fetch(USER_DATA_API, {
                        headers: { 'Authorization': `Bearer ${this.token}` }
                    });
                    if (resp.status === 401) {
                        this._clearLocal();
                    } else if (resp.ok) {
                        const result = await resp.json().catch(() => null);
                        if (result && result.status === 'success' && result.data) {
                            this._adoptScores();
                            this._applyCloudData(result.data);
                            // 本地历史比云端多（云端是很久以前的旧快照）→ 回传补齐，避免下次登录又被裁掉
                            if (this._scoresNeedPush) {
                                this._scoresNeedPush = false;
                                this._pushToCloud();
                            }
                        }
                    }
                } catch { /* 网络错误保留会话 */ }
            }
            return this;
        })();
        return this._initPromise;
    },

    async login(playerId, password) {
        if (!playerId || !password) throw new Error('请输入用户名和密码');
        if (!AUTH_API) throw new Error('本地开发环境不支持登录');
        const resp = await fetch(AUTH_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'login', playerId, password })
        });
        const result = await resp.json();
        if (!resp.ok) throw new Error(result.error || '登录失败');
        this._saveSession(result.data);
        // 换账号先隔离上一个人的本地分数，再拉云端（顺序不能反）
        this._adoptScores();
        await this._pullFromCloud();
        await this._pushToCloud();
        return result.data;
    },

    async register(playerId, password) {
        if (!playerId || !password) throw new Error('请输入用户名和密码');
        if (!AUTH_API) throw new Error('本地开发环境不支持注册');
        if (!/^.{6,20}$/.test(password)) throw new Error('密码需为6-20位');
        const resp = await fetch(AUTH_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'register', playerId, password })
        });
        const result = await resp.json();
        if (!resp.ok) throw new Error(result.error || '注册失败');
        this._saveSession(result.data);
        this._adoptScores();
        await this._pushToCloud();
        return result.data;
    },

    // 手机号一次性登录：验证码由库街区下发并校验，登录成功即自动绑定库街区
    // 首次登录由服务端自动建号；改版前的老账号按云端 kuro_phone 自动接管
    async loginWithPhone(phone, code) {
        const p = String(phone || '').trim();
        const c = String(code || '').trim();
        if (!/^1[3-9]\d{9}$/.test(p)) throw new Error('请输入正确的11位手机号');
        if (!/^\d{4,8}$/.test(c)) throw new Error('请输入短信验证码');
        if (!AUTH_API) throw new Error('本地开发环境不支持登录');
        const resp = await fetch(AUTH_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'phone_login', phone: p, code: c })
        });
        const result = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(result.error || '登录失败');
        const data = result.data || {};
        this._saveSession(data);
        this._adoptScores();
        // 同一次验证码已经建立库街区绑定，本地直接落上，页面无需再走一遍绑定流程
        if (data.kuroToken) {
            localStorage.setItem(STORAGE_KEYS.kuro_token, data.kuroToken);
            if (data.kuroPhone) localStorage.setItem(STORAGE_KEYS.kuro_phone, data.kuroPhone);
            localStorage.setItem('kurobbs_bound_user', data.playerId);
        }
        await this._pullFromCloud();
        await this._pushToCloud();
        return data;
    },

    // 找回密码 Step1：获取账号绑定的库街区手机号（脱敏）
    async getResetPhone(username) {
        if (!AUTH_API) throw new Error('本地开发环境不支持');
        const resp = await fetch(AUTH_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'reset_phone', username })
        });
        const result = await resp.json();
        if (!resp.ok) throw new Error(result.error || '请求失败');
        return result.data.phone;
    },

    // 找回密码：后端代发验证码（极验由浏览器完成，号码不经过前端）
    async sendResetCode(username, geeTestData) {
        if (!AUTH_API) throw new Error('本地开发环境不支持');
        const resp = await fetch(AUTH_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'send_reset_code', username, geeTestData })
        });
        const result = await resp.json();
        if (!resp.ok) throw new Error(result.error || '发送失败');
        return result;
    },

    // 找回密码 Step2：验证码验证 + 重置密码
    async resetPassword(username, code, newPassword) {
        if (!AUTH_API) throw new Error('本地开发环境不支持');
        const resp = await fetch(AUTH_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'reset', username, code, newPassword })
        });
        const result = await resp.json();
        if (!resp.ok) throw new Error(result.error || '重置失败');
        return result;
    },

    async logout() {
        const token = this.token;
        this._clearLocal();
        if (token && USER_DATA_API) {
            try {
                await fetch(AUTH_API, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action: 'logout', token })
                });
            } catch { /* 服务端注销失败不阻断本地登出 */ }
        }
    },

    _saveSession(data) {
        this.token = data.token;
        this.playerId = data.playerId;
        this.playerName = data.playerName || '';
        localStorage.setItem(AUTH_TOKEN_KEY, this.token);
        localStorage.setItem(AUTH_PLAYER_ID_KEY, this.playerId);
        localStorage.setItem(AUTH_PLAYER_NAME_KEY, this.playerName);
    },

    _clearLocal() {
        this.token = null;
        this.playerId = null;
        this.playerName = null;
        this._initPromise = null; // 会话失效后允许下次 init 重新拉取
        localStorage.removeItem(AUTH_TOKEN_KEY);
        localStorage.removeItem(AUTH_PLAYER_ID_KEY);
        localStorage.removeItem(AUTH_PLAYER_NAME_KEY);
        // 待上传队列不能跨账号带走：登出即清，避免把上一个账号的改动补传到新账号
        localStorage.removeItem('huaxu_scores_pending');
    },

    // 把库街区 uid 落到云端账号下：换设备登录也能直接用，不必重新同步一次
    saveRole(roleId, serverId, roleName) {
        const rid = roleId == null ? '' : String(roleId);
        if (!rid) return;
        localStorage.setItem(STORAGE_KEYS.role_id, rid);
        if (serverId) localStorage.setItem(STORAGE_KEYS.role_server, String(serverId));
        if (roleName) localStorage.setItem(STORAGE_KEYS.role_name, String(roleName));
        if (!this.isLoggedIn()) return;
        this.syncToCloud('role_id', rid);
        if (serverId) this.syncToCloud('role_server', String(serverId));
        if (roleName) this.syncToCloud('role_name', String(roleName));
    },

    // 本机缓存的 uid（登录拉云端、或本机同步过库街区都会有）
    getRole() {
        const rid = localStorage.getItem(STORAGE_KEYS.role_id);
        return rid ? {
            roleId: rid,
            serverId: localStorage.getItem(STORAGE_KEYS.role_server) || '',
            roleName: localStorage.getItem(STORAGE_KEYS.role_name) || ''
        } : null;
    },

    // 账号切换时隔离本地分数：上一个人的历史不能带进新账号
    // 注意只在「登录成功后」判断，登出/401 不清数据（避免误删本机唯一的副本）
    _adoptScores() {
        const me = this.playerId || '';
        if (!me) return;
        const owner = localStorage.getItem(SCORES_OWNER_KEY);
        if (owner && owner !== me) {
            SCORE_LOCAL_KEYS.forEach(k => {
                try { localStorage.removeItem(k); } catch { /* 忽略 */ }
            });
        }
        localStorage.setItem(SCORES_OWNER_KEY, me);
        this._maybeSplitScores();
    },

    async _pullFromCloud() {
        if (!this.token || !USER_DATA_API) return;
        try {
            const resp = await fetch(USER_DATA_API, {
                headers: { 'Authorization': `Bearer ${this.token}` }
            });
            if (!resp.ok) return;
            const result = await resp.json();
            if (result.status !== 'success' || !result.data) return;
            this._applyCloudData(result.data);
        } catch { /* 忽略 */ }
    },

    // 把云端数据写回 localStorage（init 和 _pullFromCloud 共用）
    _applyCloudData(data) {
        // 先处理按 uid 分开存的分数（wz_scores:46126488），它们没有固定的 STORAGE_KEYS 映射
        Object.entries(data).forEach(([key, v]) => {
            const parsed = parseScoreCloudKey(key);
            if (!parsed || !parsed.roleId) return;
            const storageKey = STORAGE_KEYS[parsed.cloudKey];
            if (!storageKey || !Array.isArray(v)) return;
            let local = [];
            try { local = JSON.parse(localStorage.getItem(storageKey)) || []; } catch { local = []; }
            const stamped = v.map(rec => (rec && rec.roleId ? rec : { ...rec, roleId: parsed.roleId }));
            const merged = mergeScores(local, stamped, { roleId: parsed.roleId });
            localStorage.setItem(storageKey, JSON.stringify(merged));
        });

        Object.entries(STORAGE_KEYS).forEach(([cloudKey, storageKey]) => {
            if (data[cloudKey] == null) return;
            const v = data[cloudKey];
            // 分数类：按周合并，绝不整体覆盖
            // 事故背景：云端停留在很久以前只有几周的旧快照，登录后把本地 20 周覆盖成 3 周
            if (cloudKey === 'wz_scores' || cloudKey === 'ppc_scores') {
                let local = [];
                try { local = JSON.parse(localStorage.getItem(storageKey)) || []; } catch { local = []; }
                const merged = mergeScores(local, v);
                localStorage.setItem(storageKey, JSON.stringify(merged));
                // 本地比云端更全 → 标记回传，别让云端继续停留在旧快照
                if (merged.length > (Array.isArray(v) ? v.length : 0)) this._scoresNeedPush = true;
                return;
            }
            localStorage.setItem(storageKey, STRING_KEYS.has(cloudKey) ? v : JSON.stringify(v));
            // 云端拉到的库街区绑定归属当前登录账号
            if (cloudKey === 'kuro_token' && this.playerId) {
                localStorage.setItem('kurobbs_bound_user', this.playerId);
                // 通知界面：绑定可能刚被云端恢复（换账号/换设备），要重算「已绑定/未绑定」
                try { window.dispatchEvent(new CustomEvent('huaxu-kuro-bound')); } catch { /* 忽略 */ }
            }
        });
        this._maybeSplitScores();
    },

    async _pushToCloud() {
        if (!this.token || !USER_DATA_API) return;
        // 原来是一条条串行 PUT（最多 6 条，登录后要等 1~2s），改成并发
        const jobs = [];
        for (const [cloudKey, storageKey] of Object.entries(STORAGE_KEYS)) {
            if (PUSH_EXCLUDE.has(cloudKey)) continue; // 库街区绑定只在主动绑定时推送
            const raw = localStorage.getItem(storageKey);
            if (!raw) continue;
            // 分数类：按记录里的 roleId 拆成 wz_scores:uid 逐组推送
            if (SCORE_KINDS_OF_CLOUD[cloudKey]) {
                let list;
                try { list = JSON.parse(raw); } catch { continue; }
                if (!Array.isArray(list)) continue;
                const groups = new Map();
                for (const rec of list) {
                    if (!rec || rec.week == null) continue;
                    const rid = String(rec.roleId || (this.getRole() || {}).roleId || '');
                    const pushKey = scoreCloudKey(cloudKey, rid);
                    if (!groups.has(pushKey)) groups.set(pushKey, []);
                    groups.get(pushKey).push(rec);
                }
                groups.forEach((rows, pushKey) => {
                    jobs.push(fetch(USER_DATA_API, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.token}` },
                        body: JSON.stringify({ key: pushKey, data: rows })
                    }).catch(() => null));
                });
                continue;
            }
            let payload;
            try {
                payload = STRING_KEYS.has(cloudKey) ? raw : JSON.parse(raw);
            } catch {
                continue;
            }
            jobs.push(fetch(USER_DATA_API, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.token}`
                },
                body: JSON.stringify({ key: cloudKey, data: payload })
            }).catch(() => null));
        }
        await Promise.all(jobs);
    },

    _maybeSplitScores() {
        try {
            const rid = (this.getRole() || {}).roleId || '';
            if (!rid || localStorage.getItem('huaxu_scores_uid_split') === rid) return;
            this.splitScoresByUid().then(ok => {
                if (ok) localStorage.setItem('huaxu_scores_uid_split', rid);
            }).catch(() => { /* 忽略 */ });
        } catch { /* 忽略 */ }
    },

    // 把历史整包数据按游戏 uid 拆开存（wz_scores → wz_scores:<uid>）
    // 老记录没有 roleId，归到当前绑定的 uid 上；同周重复由服务端 mergeScoreArrays 按 timestamp 取胜者
    async splitScoresByUid() {
        if (!this.token || !USER_DATA_API) return false;
        const me = (this.getRole() || {}).roleId || '';
        if (!me) return false;
        const jobs = [];
        for (const [cloudKey, storageKey] of Object.entries(SCORE_KINDS_OF_CLOUD)) {
            let list = [];
            try { list = JSON.parse(localStorage.getItem(STORAGE_KEYS[cloudKey])) || []; } catch { list = []; }
            if (!Array.isArray(list) || !list.length) continue;
            const stamped = list
                .filter(rec => rec && rec.week != null)
                .map(rec => (rec.roleId ? rec : { ...rec, roleId: me }));
            localStorage.setItem(STORAGE_KEYS[cloudKey], JSON.stringify(stamped));
            const groups = new Map();
            for (const rec of stamped) {
                const k = scoreCloudKey(cloudKey, rec.roleId || me);
                if (!groups.has(k)) groups.set(k, []);
                groups.get(k).push(rec);
            }
            groups.forEach((rows, k) => {
                jobs.push(fetch(USER_DATA_API, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.token}` },
                    body: JSON.stringify({ key: k, data: rows })
                }).catch(() => null));
            });
        }
        await Promise.all(jobs);
        return jobs.length > 0;
    },

    async syncToCloud(key, data, { allowShrink = false } = {}) {
        if (!this.token || !USER_DATA_API) return false;
        try {
            const resp = await fetch(USER_DATA_API, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.token}`,
                    ...(allowShrink ? { 'x-huaxu-shrink': '1' } : {})
                },
                body: JSON.stringify({ key, data })
            });
            return resp.ok;
        } catch {
            return false;
        }
    },

    async removeCloud(key) {
        if (!this.token || !USER_DATA_API) return false;
        try {
            const resp = await fetch(USER_DATA_API, {
                method: 'DELETE',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.token}`
                },
                body: JSON.stringify({ key })
            });
            return resp.ok;
        } catch {
            return false;
        }
    }
};

// 调试出口：localStorage 里设 huaxu_debug=1 时把实例挂到 window，方便排查「云端到底推了什么」
// 线上默认关闭，不影响普通用户
if (typeof window !== 'undefined' && typeof localStorage !== 'undefined' && localStorage.getItem('huaxu_debug') === '1') {
    window.__huaxuAuth = auth;
}
