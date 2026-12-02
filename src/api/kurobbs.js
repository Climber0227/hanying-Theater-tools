// 库街区 API 前端直连封装（CORS 已验证开放，无需后端代理）
// 参考 PGRUID / XutheringWavesUID 的开源实现：请求头无签名，浏览器直连即可
// 发码: POST /user/getSmsCodeForH5（需极验滑块结果）
// 登录: POST /user/sdkLoginForH5（手机号+验证码 → token）
// 数据: POST /gamer/role/list、/haru/roleBox/{area,prisonerCage}

const KURO_BASE = 'https://api.kurobbs.com';
const PGR_GAME_ID = 2;
const KURO_TOKEN_KEY = 'kurobbs_token';
const KURO_PHONE_KEY = 'kurobbs_phone';

export function getKuroToken() {
    return localStorage.getItem(KURO_TOKEN_KEY) || '';
}
export function setKuroToken(token) {
    if (token) localStorage.setItem(KURO_TOKEN_KEY, token);
}
export function clearKuroToken() {
    localStorage.removeItem(KURO_TOKEN_KEY);
}
export function getKuroPhone() {
    return localStorage.getItem(KURO_PHONE_KEY) || '';
}
export function setKuroPhone(phone) {
    if (phone) localStorage.setItem(KURO_PHONE_KEY, phone);
}
export function clearKuroPhone() {
    localStorage.removeItem(KURO_PHONE_KEY);
}

function randomString(len) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let out = '';
    for (let i = 0; i < len; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
    return out;
}

// 通用 POST（form-urlencoded），返回 { code, msg, data }
async function kuroPost(path, { token, data, headers = {}, source = 'h5' } = {}) {
    const h = {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'source': source,
        'devcode': randomString(32),
        ...headers
    };
    if (token) h['token'] = token;
    const body = Object.entries(data || {})
        .filter(([, v]) => v != null)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
    const resp = await fetch(`${KURO_BASE}${path}`, { method: 'POST', headers: h, body });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const result = await resp.json();
    if (typeof result !== 'object' || result === null) throw new Error('响应格式错误');
    return result;
}

function isOk(result) {
    return result.code === 0 || result.code === 200;
}

// 错误码 → 用户可读提示
export function kuroErrorText(result) {
    if (!result) return '请求失败';
    const msg = result.msg || '未知错误';
    if (result.code === 220) return '登录已过期，请重新绑定库街区';
    if (result.code === 270) return '当前网络环境存在风险，请切换网络（如 WiFi↔流量）后重试';
    if (result.code === 130) return '验证码错误，请重新输入';
    if (result.code === 132) return '验证码已过期，请重新获取';
    if (result.code === 1000) return '角色查询失败，请稍后再试';
    return msg;
}

// ===== 极验滑块 =====
const GEETEST_CAPTCHA_ID = 'ec4aa4174277d822d73f2442a165a2cd';
const GEETEST_SRCS = [
    'https://static.geetest.com/v4/gt4.js',
    'https://static.geevisit.com/v4/gt4.js'
];
const GEETEST_SCRIPT_TIMEOUT = 8000; // gt4.js 本身加载超时
const GEETEST_TOTAL_TIMEOUT = 12000; // 从点击到出框的总超时：挑战配置拉不到时 SDK 根本不回调

const NET_HINT = '请关闭广告拦截插件，或切换网络后重试';
const MSG_LOAD_FAIL = `验证组件加载失败，${NET_HINT}`;
const MSG_TIMEOUT = `滑块加载超时，${NET_HINT}`;
const MSG_INIT_FAIL = '验证组件初始化失败，请刷新页面后重试';

let gtLoader = null; // 脚本加载 Promise：成功复用、失败清空可重试
let gtActive = null; // 当前已打开的验证框：防重复 init，并让重复点击复用同一次验证

// 加载 gt4.js（多源兜底 + 超时），返回 Promise<initGeetest4>
function loadGeetest() {
    if (typeof window === 'undefined') return Promise.reject(new Error(MSG_LOAD_FAIL));
    if (window.initGeetest4) return Promise.resolve(window.initGeetest4);
    if (gtLoader) return gtLoader;

    gtLoader = new Promise((resolve, reject) => {
        let index = 0;
        let settled = false;
        const done = (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (err) {
                gtLoader = null; // 允许下次重试
                reject(err);
                return;
            }
            resolve(window.initGeetest4);
        };
        // 脚本请求挂在半路（被拦截/网络黑洞）时 onload/onerror 都不触发，必须有超时
        const timer = setTimeout(() => done(new Error(MSG_TIMEOUT)), GEETEST_SCRIPT_TIMEOUT);
        const tryLoad = () => {
            if (settled) return;
            if (index >= GEETEST_SRCS.length) return done(new Error(MSG_LOAD_FAIL));
            const script = document.createElement('script');
            script.src = GEETEST_SRCS[index++];
            script.async = true;
            script.onload = () => {
                if (settled) return;
                if (window.initGeetest4) done();
                else tryLoad(); // 文件回来了但没挂上 SDK，换下一个源
            };
            script.onerror = () => {
                script.remove(); // 别把坏标签留在页面里
                tryLoad();
            };
            document.head.appendChild(script);
        };
        tryLoad();
    });
    return gtLoader;
}

// 弹窗打开时预热脚本，把「首点等 1-3 秒」挪到用户输手机号的时间里
export function preloadGeetest() {
    loadGeetest().catch(() => { /* 预热失败不打扰用户，点击时还会再试 */ });
}

// 弹出极验滑块，返回 geeTestData 字符串（需提交给发码接口）
export function showGeetestCaptcha() {
    if (gtActive) return gtActive; // 已经开着就直接复用，避免叠出第二个框

    const promise = loadGeetest().then(init => new Promise((resolve, reject) => {
        let settled = false;
        let captcha = null;
        let timer = null;

        const finish = (ok, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            gtActive = null;
            if (ok) {
                resolve(value);
                return;
            }
            // 失败/超时必须收掉验证框：它的全屏透明遮罩会吞掉页面所有点击
            try { if (captcha && typeof captcha.destroy === 'function') captcha.destroy(); } catch { /* 忽略 */ }
            reject(value);
        };

        timer = setTimeout(() => finish(false, new Error(MSG_TIMEOUT)), GEETEST_TOTAL_TIMEOUT);

        const safe = (fn) => { try { fn(); } catch { /* 老版本 SDK 可能没有该事件 */ } };

        try {
            const instance = init({ captchaId: GEETEST_CAPTCHA_ID, product: 'bind' }, (c) => {
                // 回调一到就说明挑战配置已拉取、框即将出来：超时只兜「出不来」这一段，
                // 之后用户慢慢拖滑块不能被 12 秒打断
                clearTimeout(timer);
                captcha = c;
                safe(() => c.onSuccess(() => {
                    const result = c.getValidate();
                    if (!result) return finish(false, new Error('未获取到验证结果，请重试'));
                    result.captcha_id = GEETEST_CAPTCHA_ID;
                    finish(true, JSON.stringify(result));
                }));
                safe(() => c.onError(() => finish(false, new Error('验证服务出错，请稍后重试'))));
                safe(() => c.onClose(() => finish(false, new Error('已取消验证'))));
                try {
                    c.showBox();
                } catch {
                    finish(false, new Error(MSG_INIT_FAIL));
                }
            });
            // init 同步返回 false 表示初始化失败（多数是域名/网络被拦）
            if (instance === false) finish(false, new Error(MSG_INIT_FAIL));
        } catch {
            finish(false, new Error(MSG_INIT_FAIL));
        }
    }));

    gtActive = promise;
    promise.catch(() => { /* 由调用方展示错误，这里只防未处理拒绝告警 */ });
    return promise;
}

// ===== 发码 / 登录 =====

// 发送短信验证码（需先通过极验滑块）
export async function sendSmsCode(mobile, geeTestData) {
    const result = await kuroPost('/user/getSmsCodeForH5', {
        data: { mobile, geeTestData }
    });
    if (!isOk(result)) throw new Error(kuroErrorText(result));
    return result;
}

// 手机号+验证码登录，返回 token
export async function kuroLogin(mobile, code) {
    const devCode = randomString(32).toUpperCase();
    let result = await kuroPost('/user/sdkLoginForH5', {
        data: { mobile, code, devCode }
    });
    if (!isOk(result) && result.code !== 130 && result.code !== 132) {
        // 兜底尝试 sdkLogin（参数一致）
        const retry = await kuroPost('/user/sdkLogin', {
            data: { mobile, code, devCode }
        });
        if (isOk(retry)) result = retry;
    }
    if (!isOk(result)) throw new Error(kuroErrorText(result));
    const token = result.data && result.data.token;
    if (!token) throw new Error('登录成功但未返回 token');
    setKuroToken(token);
    return { token, data: result.data };
}

// ===== 角色与游戏数据 =====

// 账号角色列表（探测 serverId / roleId）
export async function getKuroRoleList(token) {
    const result = await kuroPost('/gamer/role/list', {
        token,
        data: { gameId: PGR_GAME_ID }
    });
    if (!isOk(result)) throw new Error(kuroErrorText(result));
    return Array.isArray(result.data) ? result.data : [];
}

async function gameRequest(path, token, roleId, serverId, extra = {}) {
    const result = await kuroPost(path, {
        token,
        data: { serverId, roleId, ...extra }
    });
    if (!isOk(result)) throw new Error(kuroErrorText(result));
    return result.data;
}

// 纷争战区数据
export async function getAreaData(token, roleId, serverId) {
    return gameRequest('/haru/roleBox/area', token, roleId, serverId);
}

// 刷新战双游戏数据（等同库街区App打开页面时的触发：服务器从游戏拉取最新数据）
// 同步前先调它，避免拿到服务器缓存的旧成绩
export async function refreshKuroData(token, roleId, serverId) {
    return gameRequest('/haru/roleBox/refreshData', token, roleId, serverId);
}

// 账号数据（角色名/服务器/等级/勋阶/头像）
export async function getAccountData(token, roleId, serverId) {
    return gameRequest('/haru/roleBox/accountData', token, roleId, serverId);
}

// 幻痛囚笼数据
export async function getPrisonerCageData(token, roleId, serverId) {
    return gameRequest('/haru/roleBox/prisonerCage', token, roleId, serverId);
}

// 角色列表（含战力 fightAbility，用于对比展示）
export async function getRoleIndexData(token, roleId, serverId) {
    return gameRequest('/haru/roleBox/roleIndex', token, roleId, serverId);
}
