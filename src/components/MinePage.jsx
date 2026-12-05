import React, { useEffect, useMemo, useRef, useState } from 'react';
import { fetchJson } from '../api/client.js';
import { apiUrl, getImageUrl } from '../api/config.js';
import { getFollows, saveFollows } from '../api/storage.js';
import { auth } from '../api/auth.js';
import { readScores, writeScores, removeScore, syncScores, syncState, flushPendingScores } from '../api/scoreStore.js';
import { rebuildWzHistory } from '../api/historyRebuild.js';
import { syncHistoryRanks } from '../api/rankDb.js';
import { pushWeekSnapshot } from '../api/snapshot.js';
import {
    getKuroToken, clearKuroToken,
    getKuroPhone, setKuroPhone, clearKuroPhone,
    sendSmsCode, kuroLogin, showGeetestCaptcha, preloadGeetest,
    getKuroRoleList, getAreaData, getPrisonerCageData, getRoleIndexData, refreshKuroData, getAccountData
} from '../api/kurobbs.js';
import { formatNumber } from '../utils/format.js';
import { getTeamKey, getQualityInfo, formatScoreCompact, getMondayStart } from '../utils/format.js';
import { computeRankingGroups } from '../utils/modalData.js';
import { loadWarzone } from '../api/client.js';
import { DIFFICULTY_OPTIONS, getDifficultyLabel } from '../api/config.js';
import { CHAR_ICONS } from '../data/charIcons.js';
import Modal from './Modals/Modal.jsx';
import { CurveChart } from './Modals/CurveModal.jsx';
import ChallengeSection from './ChallengeSection.jsx';
import useMediaQuery, { MOBILE_QUERY } from '../hooks/useMediaQuery.js';
import { useTrendData } from '../hooks/useTrendData.js';
import { useCountUp } from '../utils/countUp.js';

// 阶级字符串 → 榜单 rank 数字（1=B 2=A 3=S 4=SS 5=SSS 6=SSS+）
const GRADE_TO_RANK = { 'B': 1, 'A': 2, 'S': 3, 'SS': 4, 'SSS': 5, 'SSS+': 6 };

// 记录到底存在哪儿：云端已同步 / 待上传 / 仅本地只读
function StoreChip({ state }) {
    if (state === 'cloud') return <em className="score-store cloud" title="记录已保存在云端账号下，换设备登录即可看到">云端已同步</em>;
    if (state === 'pending') return <em className="score-store pending" title="这条改动还没传上云端，联网后会自动补传">待上传</em>;
    return <em className="score-store local" title="未登录时记录只读，登录后才会写入云端">仅本地</em>;
}
// 本周按时采样（多次同步的时间序列）
const TODAY_SAMPLES_KEY = 'my_wz_today_samples';
// 最近一次同步的本周数据（刷新后先显示本地，再异步更新）
const LAST_SYNC_KEY = 'my_wz_last_sync';
// 最近一次「按官方历史补全」的时间（12 小时内不重复自动补）
const REBUILD_AT_KEY = 'my_wz_rebuild_at';
const RANK_SYNC_AT_KEY = 'my_wz_rank_sync_at';

// 段位（组名 + 区间）→ 难度 ID（如 英雄小队 + 80-120 → 15）
// 库街区 groupName 带"小队"后缀（如 "英雄小队"），groupLevel 带空格（如 "80 - 120"），
// 匹配时归一化 + 包含匹配；失败时同段位组内取最高区间，不再跨段位 fallback
function matchDifficulty(groupName, groupLevel) {
    const norm = v => String(v || '')
        .replace(/[\s\u3000]/g, '')   // 半角/全角空格
        .replace(/[～~—－_]/g, '-')    // 区间分隔符变体归一为 -
        .replace(/[（）()]/g, '');     // 括号
    const name = norm(groupName);
    const level = norm(groupLevel);
    if (!name) return '16';
    // 组名包含匹配："英雄小队" ↔ "英雄" 双向包含，避免后缀（小队）导致匹配失败
    const groupMatch = (labelGroup, n) => {
        const lg = norm(labelGroup);
        return lg === n || (n.includes(lg) && lg.length >= 2) || (lg.includes(n) && n.length >= 2);
    };
    let opt = null;
    if (level) {
        opt = DIFFICULTY_OPTIONS.find(o => groupMatch(o.label.split(' ')[0], name) && norm(o.label).includes(level));
    }
    if (!opt) {
        // 区间匹配不到（如接口缺 groupLevel）：同段位组内取最高区间（80-120）
        const group = DIFFICULTY_OPTIONS.filter(o => groupMatch(o.label.split(' ')[0], name));
        if (group.length > 0) opt = group[0];
    }
    return opt ? opt.value : '16';
}

// 按段位拉取榜单，计算一条战区记录的排名：
// 各区「同阵容同阶级」排名 + 总榜排名 + 晋级前100差距
// week 传 null 表示本周（同步保存时），传周号表示历史周（旧记录排名重算时）
async function computeWzRanks(zoneScores, total, groupName, groupLevel, week) {
    let diff = matchDifficulty(groupName, groupLevel);
    let totalRank = 0;
    let totalDiff = 0;
    try {
        const wz = await loadWarzone(diff, week);
        const fullZones = (wz.warzone && wz.warzone.area && wz.warzone.area.zones) || [];
        zoneScores = zoneScores.map(z => {
            const full = fullZones.find(f => f.name === z.name);
            if (!full) return z;
            const tagged = { ...z, ...extractZoneTags(full) };
            if (!z.team || z.team.length === 0) return tagged;
            const myChars = z.team.map(t => ({ id: t.id || t.name, rank: GRADE_TO_RANK[t.grade] || 0 }));
            const myKey = getTeamKey(myChars);
            const teams = computeRankingGroups(wz.rankings || [], full.id, '');
            const group = teams.find(t => getTeamKey(t.chars) === myKey);
            if (!group) return tagged;
            const rank = group.players.filter(p => p.score > z.score).length + 1;
            return { ...tagged, teamRank: { rank, total: group.players.length } };
        });
        // 总榜排名 + 晋级前100差距
        const totalScores = (wz.rankings || []).map(r => r.score || 0).filter(s => s > 0).sort((a, b) => b - a);
        totalRank = totalScores.filter(s => s > total).length + 1;
        const gate = totalScores.length >= 100 ? totalScores[99] : (totalScores.length ? totalScores[totalScores.length - 1] : 0);
        totalDiff = gate > 0 ? gate - total : 0;
    } catch { /* 排名计算失败不影响保存 */ }
    return { zoneScores, totalRank, totalDiff, diff };
}

const WZ_SCORE_KEY = 'my_wz_scores';
const PPC_SCORE_KEY = 'my_ppc_scores';
const KURO_AUTO_SYNC_KEY = 'kurobbs_auto_sync_time';
const KURO_AUTO_SYNC_INTERVAL = 10 * 1000; // 进入页面主动同步，10s 防抖（防快速连点）

function getScores(key) {
    // 分数类走 scoreStore：带形状校验 + 按周去重，避免脏数据把整个列表带崩
    if (key === WZ_SCORE_KEY) return readScores('wz');
    if (key === PPC_SCORE_KEY) return readScores('ppc');
    try { return JSON.parse(localStorage.getItem(key)) || []; } catch { return []; }
}

function evaluateWzScore(total) {
    if (total >= 80000000) return { text: '传奇顶级肘子', level: 6 };
    if (total >= 50000000) return { text: '传奇大肘子', level: 5 };
    if (total >= 40000000) return { text: '传奇中肘子', level: 4 };
    if (total >= 30000000) return { text: '传奇区小肘子', level: 3 };
    if (total >= 15000000) return { text: '保送传奇', level: 2 };
    if (total >= 10000000) return { text: '会放人物技能', level: 1 };
    return { text: '菜福', level: 0 };
}

const EVAL_DESCS = ['英雄区保不了级系列', '运气好英雄区保级', '', '', '', '', ''];

// 手机号脱敏显示（138****0000）
function maskPhone(p) {
    if (!p) return '';
    return String(p).replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2');
}

// 顶部一条提示：只在已登录但库街区还没绑定时出现，告诉用户为什么需要重登一次
function OnboardStrip({ loggedIn, kuroBound, authReady, phone }) {
    if (!authReady || !loggedIn || kuroBound) return null;
    return (
        <div className="mine-onboard">
            <span className="mo-dot" />
            <span className="mo-text">
                {phone
                    ? `库街区绑定已失效（换过账号或登录过期）：点右上角「补绑库街区」，用 ${maskPhone(phone)} 收一次验证码即可恢复。`
                    : '库街区还没绑定：点右上角「补绑库街区」，用手机号重新登录一次即可自动完成绑定。'}
            </span>
        </div>
    );
}

// 登录弹窗：一个手机号走完整个流程
// 验证码由库街区下发，服务端用同一张验证码登录库街区 → 登录即自动完成库街区绑定
// 老用户可展开「用老账号密码登录」，绑定过库街区的老账号会被手机号登录自动接管（历史数据不丢）
function LoginModal({ onClose, onLoggedIn, userLoggedIn, kuroBound }) {
    const [legacy, setLegacy] = useState(false); // 展开老账号密码登录
    const [forceForm, setForceForm] = useState(false); // 已登录时主动切换账号
    // 倒计时定时器：弹窗关闭/组件卸载时清理，避免泄漏与卸载后 setState
    const countdownTimerRef = useRef(null);
    useEffect(() => () => { if (countdownTimerRef.current) { clearInterval(countdownTimerRef.current); countdownTimerRef.current = null; } }, []);
    // 弹窗一打开就预热极验脚本：等用户输完手机号再点发送时，滑块基本是秒出
    useEffect(() => { preloadGeetest(); }, []);
    // 手机号登录
    const [phone, setPhone] = useState('');
    const [code, setCode] = useState('');
    const [countdown, setCountdown] = useState(0);
    // 老账号密码登录
    const [id, setId] = useState('');
    const [pw, setPw] = useState('');
    const [msg, setMsg] = useState('');
    const [busy, setBusy] = useState('');

    const sendCode = async () => {
        if (!/^1[3-9]\d{9}$/.test(phone)) return setMsg('请输入正确的11位手机号');
        setMsg('请完成滑块验证…');
        try {
            const gt = await showGeetestCaptcha();
            setMsg('正在发送验证码…');
            await sendSmsCode(phone, gt);
            setMsg('验证码已发送，请查收短信');
            let n = 60;
            setCountdown(n);
            countdownTimerRef.current = setInterval(() => {
                n -= 1;
                if (n <= 0) { clearInterval(countdownTimerRef.current); countdownTimerRef.current = null; setCountdown(0); } else setCountdown(n);
            }, 1000);
        } catch (e) {
            setMsg(e.message || '发送失败');
        }
    };

    const doPhone = async () => {
        if (busy) return;
        if (!/^1[3-9]\d{9}$/.test(phone)) return setMsg('请输入正确的11位手机号');
        if (!/^\d{4,8}$/.test(code)) return setMsg('请输入短信验证码');
        setMsg('');
        setBusy('登录中…');
        try {
            const data = await auth.loginWithPhone(phone, code);
            setBusy('');
            onLoggedIn && onLoggedIn(data);
        } catch (e) {
            setBusy('');
            setMsg(e.message || '登录失败');
        }
    };

    const doLegacy = async () => {
        if (busy) return;
        setMsg('');
        setBusy('登录中…');
        try {
            await auth.login(id.trim(), pw);
            setBusy('');
            onLoggedIn && onLoggedIn();
        } catch (e) {
            setBusy('');
            setMsg(e.message || '登录失败');
        }
    };

    // 已登录：显示状态，可主动切换账号
    if (userLoggedIn && !forceForm) {
        return (
            <Modal title="账号" onClose={onClose}>
                <div className="login-modal-body">
                    <div className="login-done">
                        <div className="login-done-icon">✓</div>
                        <div className="login-done-text">
                            <b>已登录</b>
                            <span>账号：{auth.playerName || auth.playerId}</span>
                            <span>库街区：{kuroBound ? `已绑定 ${maskPhone(getKuroPhone())}` : '未绑定'}</span>
                            <span>分数保存自动同步云端，换设备登录即可查看历史</span>
                        </div>
                    </div>
                    <button className="bind-btn" style={{ width: '100%', minHeight: 44 }} onClick={onClose}>完成</button>
                    <button className="login-modal-switch" onClick={() => { setForceForm(true); setMsg(''); }}>
                        换个账号登录
                    </button>
                </div>
            </Modal>
        );
    }

    return (
        <Modal title={legacy ? '老账号登录' : '手机号登录'} onClose={onClose}>
            {legacy ? (
                <div className="login-modal-body">
                    <input
                        className="bind-input"
                        style={{ width: '100%', maxWidth: 'none' }}
                        placeholder="老账号用户名"
                        value={id}
                        onChange={e => setId(e.target.value)}
                    />
                    <input
                        className="bind-input"
                        style={{ width: '100%', maxWidth: 'none' }}
                        type="password"
                        placeholder="密码"
                        value={pw}
                        onChange={e => setPw(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') doLegacy(); }}
                    />
                    <button className="bind-btn" style={{ width: '100%', minHeight: 44 }} disabled={!!busy} onClick={doLegacy}>
                        {busy || '登录'}
                    </button>
                    <button className="login-modal-switch" onClick={() => { setLegacy(false); setMsg(''); }}>
                        改用手机号登录
                    </button>
                    {msg && <div className="data-mgmt-msg">{msg}</div>}
                </div>
            ) : (
                <div className="login-modal-body">
                    <div className="kuro-bound-hint">
                        验证码由库街区下发，登录后自动绑定库街区，可直接同步分数。首次登录自动创建账号。
                    </div>
                    <input
                        className="bind-input"
                        style={{ width: '100%', maxWidth: 'none' }}
                        inputMode="numeric"
                        maxLength={11}
                        placeholder="手机号"
                        value={phone}
                        onChange={e => setPhone(e.target.value.replace(/\D/g, '').slice(0, 11))}
                    />
                    <div className="login-modal-code-row">
                        <input
                            className="bind-input"
                            inputMode="numeric"
                            maxLength={8}
                            placeholder="短信验证码"
                            value={code}
                            onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                            onKeyDown={e => { if (e.key === 'Enter') doPhone(); }}
                        />
                        <button className="bind-btn login-modal-send" disabled={countdown > 0 || !!busy} onClick={sendCode}>
                            {countdown > 0 ? `${countdown}s` : '发送验证码'}
                        </button>
                    </div>
                    <button className="bind-btn" style={{ width: '100%', minHeight: 44 }} disabled={!!busy} onClick={doPhone}>
                        {busy || '登录'}
                    </button>
                    <button className="login-modal-switch" onClick={() => { setLegacy(true); setMsg(''); }}>
                        已有老账号？用密码登录
                    </button>
                    {msg && <div className="data-mgmt-msg">{msg}</div>}
                </div>
            )}
        </Modal>
    );
}

// 周区间日期标签：由保存时刻推算所在周的周一~周日（同年 Y.M.D~M.D，跨年两端带年）
function weekRangeLabel(ts) {
    if (!ts) return '';
    try {
        const d = new Date(ts);
        const offset = (d.getDay() + 6) % 7;
        const mon = new Date(d);
        mon.setDate(d.getDate() - offset);
        const sun = new Date(mon);
        sun.setDate(mon.getDate() + 6);
        const start = `${mon.getFullYear()}.${mon.getMonth() + 1}.${mon.getDate()}`;
        const end = sun.getFullYear() === mon.getFullYear()
            ? `${sun.getMonth() + 1}.${sun.getDate()}`
            : `${sun.getFullYear()}.${sun.getMonth() + 1}.${sun.getDate()}`;
        return `${start}~${end}`;
    } catch { return ''; }
}

// 从完整区数据提取区元信息：机制标签（怪数量按机制名映射：困兽犹斗=单怪/祸不单行=双怪/其他=群怪）
// + 子区名（如熵钟异数区可选打猩红冰原/岩流深壑，分数取高者；buffs 中与区名不同者为子区名）
function extractZoneTags(full) {
    const desc = (full && full.description) || '';
    const mech = desc.split('：')[0].split(':')[0];
    const monster = mech === '困兽犹斗' ? '单怪' : mech === '祸不单行' ? '双怪' : mech ? '群怪' : '';
    const subZones = ((full && full.buffs) || [])
        .map(b => b.name)
        .filter(n => n && n !== (full && full.name));
    return { mech, monster, subZones };
}

const GRADE_CLASS = { 'SSS+': 'sssp', SSS: 'sss', SS: 'ss', S: 's', A: 'a', B: 'b' };

// 历史记录里的阵容头像条：优先用记录自带的 icon（库街区同步），
// 其次用 id 查 charIcons 索引（huaxu 榜单重建的记录没有 icon 字段）。
function ZoneTeam({ team }) {
    const list = Array.isArray(team) ? team.slice(0, 3) : [];
    if (list.length === 0) return null;
    const names = list.map(c => c.frameName || c.characterName || c.name || '').filter(Boolean).join(' / ');
    const fullNames = list.map(c => `${c.characterName || c.name || ''}${c.frameName ? '·' + c.frameName : ''}`).filter(Boolean).join(' / ');
    return (
        <span className="score-cell-team">
            <span className="sct-avatars">
                {list.map((c, i) => {
                    const icon = c.icon || CHAR_ICONS[String(c.id)] || '';
                    const name = c.name || c.characterName || '';
                    const frame = c.frameName ? `·${c.frameName}` : '';
                    const label = `${name}${frame} ${c.grade || ''}`.trim();
                    if (icon) {
                        const src = String(icon).startsWith('http') ? icon : getImageUrl(icon);
                        return (
                            <img
                                key={i}
                                className="sct-avatar"
                                src={src}
                                alt={label}
                                title={label}
                                loading="lazy"
                                onError={e => { e.currentTarget.style.display = 'none'; }}
                            />
                        );
                    }
                    return (
                        <i key={i} className={`sct-chip sct-${GRADE_CLASS[c.grade] || 'x'}`} title={label}>
                            {name.slice(0, 1) || '?'}
                        </i>
                    );
                })}
            </span>
            {names && <span className="sct-names" title={fullNames || names}>{names}</span>}
        </span>
    );
}

function ScoreTable({ rows, columns, renderCell, onDelete, groupCol, onTeam, renderTotalRank, tip, currentRoleId, action, showDelete = false }) {
    if (rows.length === 0) return null;
    const hasTeam = s => (s.zones || []).some(z => (z.team || []).length > 0);
    return (
        <>
            <div className="score-history-title">
                <span className="score-history-name">历史记录</span>
                {action && <div className="score-history-action">{action}</div>}
                {tip && <span className="score-history-tip">{tip}</span>}
            </div>
            <div className="table-scroll">
                <table className="score-table">
                <thead>
                    <tr>
                        {groupCol && <th>段位</th>}
                        <th>周</th>
                        {columns.map((c, i) => <th key={i}>{c}</th>)}
                        <th>总分</th>
                        {onTeam && <th>阵容</th>}
                        {showDelete && <th></th>}
                    </tr>
                </thead>
                <tbody>
                    {rows.map(s => (
                        <tr key={`${s.week}-${s.weekTo || ''}`}>
                            {groupCol && (
                                <td>
                                    {s.groupName || '-'}{s.groupLevel ? `(${s.groupLevel})` : ''}
                                    {s.roleId && currentRoleId && String(s.roleId) !== String(currentRoleId) && (
                                        <em className="score-src alien" title={`这条记录属于角色 ${s.roleId}，不是当前账号（旧版同步串号残留），不会被当成本角色的记录`}>
                                            他号
                                        </em>
                                    )}
                                    <em
                                        className={`score-src ${s.source === 'huaxu-history' || s.source === 'kuro-history' ? 'official' : s.source === 'rank-db' ? 'rank' : 'legacy'}`}
                                        title={s.source === 'huaxu-history' || s.source === 'kuro-history'
                                            ? '来源：huaxu 个人历史接口 /servers/cn/players/{uid}/warzone（官方结算值：分数、区数、阵容）'
                                            : s.source === 'rank-db'
                                                ? '来源：榜单镜像库（当周该段位 top100 结算数据）'
                                                : '来源：库街区同步或旧本地记录，若与官方历史冲突会以官方数据为准'}
                                    >
                                        {s.source === 'huaxu-history' || s.source === 'kuro-history' ? '官方' : s.source === 'rank-db' ? '榜单' : '同步'}
                                    </em>
                                </td>
                            )}
                            <td className="score-week-cell">
                                第{s.weekTo && String(s.weekTo) !== String(s.week) ? `${s.weekTo}–${s.week}` : s.week}周
                                {s.count > 1 ? null : (
                                    <span className="score-week-range">{weekRangeLabel(s.timestamp)}</span>
                                )}
                            </td>
                            {renderCell(s)}
                            <td className="score-total">
                                <span>{s.total == null ? '—' : formatNumber(s.total)}</span>
                                {renderTotalRank && renderTotalRank(s)}
                            </td>
                            {onTeam && (
                                <td>
                                    {hasTeam(s) && (
                                        <button className="score-team-btn" onClick={() => onTeam(s)}>查看</button>
                                    )}
                                </td>
                            )}
                            {showDelete && <td><button className="score-delete" onClick={() => onDelete && onDelete(s.week)}>删除</button></td>}
                        </tr>
                    ))}
                </tbody>
            </table>
            </div>
        </>
    );
}

// 连续未上榜的周合并成一行，否则上百个「未上榜」会把表刷满、真实记录被挤到后面
function collapseRows(list, limit = 20) {
    const out = [];
    for (const s of list) {
        if (s.missing) {
            const last = out[out.length - 1];
            if (last && last.missing) {
                last.weekTo = s.week;   // 更早的周
                last.count += 1;
            } else {
                out.push({ ...s, weekTo: s.week, count: 1 });
            }
        } else {
            out.push(s);
        }
    }
    return out.slice(0, limit);
}

// 历史记录阵容弹窗（展示记录中保存的角色 + 阶级）
function HistoryTeamModal({ record, onClose }) {
    if (!record) return null;
    return (
        <Modal title={`第${record.week}周 阵容`} sub={record.groupName || ''} onClose={onClose}>
            <div className="history-team">
                {(record.zones || []).map((z, i) => (
                    <div className="history-team-zone" key={i}>
                        <div className="history-team-zone-head">
                            <span className="history-team-zone-name">{z.name}</span>
                            <span className="history-team-zone-score">{formatNumber(z.score)}</span>
                        </div>
                        <div className="history-team-chars">
                            {(z.team || []).map((t, k) => (
                                <span className="week-char" key={k}>
                                    {t.name || '?'}
                                    {t.grade && <em>{t.grade}</em>}
                                </span>
                            ))}
                        </div>
                    </div>
                ))}
            </div>
        </Modal>
    );
}

// 删除确认弹窗
function DeleteConfirmModal({ pending, label, onConfirm, onClose }) {
    if (!pending) return null;
    return (
        <Modal title="删除记录" sub={label} onClose={onClose}>
            <div className="delete-confirm">
                <div className="delete-confirm-text">删除后不可恢复，确认删除这条历史记录？</div>
                <div className="delete-confirm-btns">
                    <button className="bind-set-btn" onClick={onClose}>取消</button>
                    <button className="delete-confirm-btn" onClick={() => { onConfirm(); onClose(); }}>确认删除</button>
                </div>
            </div>
        </Modal>
    );
}

// 分数趋势（今日按时 + 本周按天，三区 + 总分；缺失时段：首次同步前=0，之后延续最新）
// 数据用 useTrendData 稳定引用：只有同步发生（syncStamp）或区列表变化才重算，避免动画反复重播
// 手机端不直接展示：收进「本周分数」卡片的二级弹窗（WeekScoreCard 内趋势按钮打开）
function MyTrendSection({ zones, syncStamp }) {
    const isMobile = useMediaQuery(MOBILE_QUERY);
    const { todayData, dayData, hasToday, hasWeek, zoneList } = useTrendData(zones, syncStamp);
    if (isMobile) return null;
    if (!hasToday && !hasWeek) {
        return <div className="mine-empty">同步一次分数后，这里会显示今日与本周的分数曲线</div>;
    }

    return (
        <div className="trend-grid">
            <CurveChart title="今日按时趋势" data={todayData} zones={zoneList} mode="today" hasData={hasToday} showTotal startDelay={0} />
            <CurveChart title="本周按天趋势（周一~周日）" data={dayData} zones={zoneList} mode="week" hasData={hasWeek} showTotal startDelay={260} />
        </div>
    );
}

// 战区历史记录（本周分数由「本周分数」卡片展示）
function WzScoreSection({ zones, syncStamp, onChanged, roleId }) {
    const [scores, setScores] = useState(getScores(WZ_SCORE_KEY));
    const [pendingWeek, setPendingWeek] = useState(null);
    const [teamRecord, setTeamRecord] = useState(null);
    const [rebuild, setRebuild] = useState({ state: 'idle', msg: '' });
    const rebuildBusyRef = useRef(false);
    const recalcOneRef = useRef(null);
    const recalcDoneRef = useRef({}); // 已完成排名重算的周（防重复请求）
    const backfillDoneRef = useRef({}); // 已尝试过机制标签补齐的周（补不出来也不能无限重试）
    const [rankSync, setRankSync] = useState({ state: 'idle', msg: '' });
    const rankSyncBusyRef = useRef(false);

    useEffect(() => { setScores(getScores(WZ_SCORE_KEY)); }, [syncStamp]);

    // 旧记录机制标签补齐：历史数据保存时无 mech/weather 字段，按记录周请求 API 补标签并写回
    useEffect(() => {
        // 旧记录补齐：monster 或 subZones 字段缺失都触发（subZones 为空数组属正常，仅字段缺失需补）
        const needsBackfill = scores.filter(s =>
            !backfillDoneRef.current[String(s.week)] &&
            (s.zones || []).some(z => z.subZones === undefined || !z.monster)
        );
        if (needsBackfill.length === 0) return;
        let cancelled = false;
        (async () => {
            const patches = [];
            for (const s of needsBackfill) {
                backfillDoneRef.current[String(s.week)] = true; // 先标记再请求，避免 setScores 回灌后重复触发
                try {
                    const diff = matchDifficulty(s.groupName, s.groupLevel);
                    const wz = await loadWarzone(diff, s.week);
                    const fullZones = (wz.warzone && wz.warzone.area && wz.warzone.area.zones) || [];
                    const patched = {
                        ...s,
                        zones: (s.zones || []).map(z => {
                            const full = fullZones.find(f => f.name === z.name);
                            if (!full) return z;
                            return { ...z, ...extractZoneTags(full) };
                        })
                    };
                    patches.push(patched);
                } catch { /* 历史周数据不可得则保持原样 */ }
                if (cancelled) return;
            }
            if (cancelled || patches.length === 0) return;
            // 写盘用「读-合并-写」，不和另一个排名修正 effect 抢同一份快照
            const all = writeScores('wz', patches);
            setScores(all);
        })();
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scores]);

    // 历史记录排名修正：旧记录保存时若段位匹配失败（fallback 传奇），
    // 按记录实际段位（groupName+groupLevel）重算各区同阵容排名 + 总榜排名 + 晋级差距，并写回
    useEffect(() => {
        const needsRecalc = scores.filter(s =>
            !recalcDoneRef.current[String(s.week)] &&
            (s.diff === undefined || String(s.diff) !== String(matchDifficulty(s.groupName, s.groupLevel)))
        );
        if (needsRecalc.length === 0) return;
        let cancelled = false;
        (async () => {
            const patches = [];
            for (const s of needsRecalc) {
                if (cancelled) break;
                try {
                    const zoneScores = (s.zones || []).map(z => ({ name: z.name, score: z.score || 0, team: z.team || [], times: z.times || 0 }));
                    const res = await computeWzRanks(zoneScores, s.total || 0, s.groupName, s.groupLevel, s.week);
                    patches.push({
                        ...s,
                        diff: res.diff,
                        zones: res.zoneScores,
                        totalRank: res.totalRank > 0 ? res.totalRank : 0,
                        totalDiff: res.totalDiff > 0 ? res.totalDiff : 0
                    });
                    recalcDoneRef.current[String(s.week)] = true;
                } catch { /* 历史周数据不可得则保持原样 */ }
            }
            if (cancelled || patches.length === 0) return;
            const all = writeScores('wz', patches);
            setScores(all);
        })();
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scores]);

    const del = week => {
        if (!auth.isLoggedIn()) {
            setRebuild({ state: 'error', msg: '未登录：记录只读，登录后才会写入云端' });
            return;
        }
        const next = removeScore('wz', week);
        setScores(next);
        onChanged && onChanged();
    };

    // 单周按需重算同阵容排名（官方历史接口不带排行榜，点「—」时才去拉那一周的榜单）
    const recalcOneWeek = async week => {
        if (recalcOneRef.current) return;
        const rec = getScores(WZ_SCORE_KEY).find(s => String(s.week) === String(week));
        if (!rec) return;
        recalcOneRef.current = String(week);
        setRebuild(prev => (prev.state === 'running' ? prev : { state: 'running', msg: `正在重算第 ${week} 周的排名…` }));
        try {
            const zoneScores = (rec.zones || []).map(z => ({ name: z.name, score: z.score || 0, team: z.team || [], times: z.times || 0 }));
            const r = await computeWzRanks(zoneScores, rec.total || 0, rec.groupName, rec.groupLevel, rec.week);
            const all = writeScores('wz', [{
                ...rec,
                zones: r.zoneScores,
                totalRank: r.totalRank > 0 ? r.totalRank : rec.totalRank || 0,
                totalDiff: r.totalDiff > 0 ? r.totalDiff : 0
            }]);
            setScores(all);
            setRebuild({ state: 'idle', msg: '' });
        } catch {
            setRebuild({ state: 'error', msg: '该周榜单拉取失败，稍后再试' });
        } finally {
            recalcOneRef.current = null;
        }
    };

    // 用官方历史接口重建历史（云端被覆盖 / 换设备 / 新账号都能补齐）
    const runRebuild = async auto => {
        if (!auth.isLoggedIn()) {
            setRebuild({ state: 'error', msg: '未登录：战区记录只读，登录后才会写入云端' });
            return;
        }
        if (!roleId || rebuildBusyRef.current) return;
        rebuildBusyRef.current = true;
        setRebuild({ state: 'running', msg: auto ? '正在按官方历史补全…' : '正在拉取官方历史，约 10 秒…' });
        try {
            const res = await rebuildWzHistory(roleId);
            try { localStorage.setItem(REBUILD_AT_KEY, String(Date.now())); } catch { /* 忽略 */ }
            if (res.added || res.filled) {
                setScores(getScores(WZ_SCORE_KEY));
                setRebuild({
                    state: 'done',
                    msg: `已补齐：新增 ${res.added} 周，补全 ${res.filled} 周阵容，共 ${res.total} 周`
                });
                onChanged && onChanged();
                // 官方历史接口不带排行榜，最近 3 周的同阵容排名单独重算（其余周打开时显示「—」）
                const targets = getScores(WZ_SCORE_KEY)
                    .filter(s => (s.zones || []).some(z => (z.team || []).length > 0 && !z.teamRank))
                    .slice(0, 3);
                const patches = [];
                for (const s of targets) {
                    try {
                        const zoneScores = (s.zones || []).map(z => ({ name: z.name, score: z.score || 0, team: z.team || [], times: z.times || 0 }));
                        const r = await computeWzRanks(zoneScores, s.total || 0, s.groupName, s.groupLevel, s.week);
                        patches.push({
                            ...s,
                            zones: r.zoneScores,
                            totalRank: r.totalRank > 0 ? r.totalRank : s.totalRank || 0,
                            totalDiff: r.totalDiff > 0 ? r.totalDiff : 0
                        });
                        recalcDoneRef.current[String(s.week)] = true;
                    } catch { /* 单周失败不影响整体 */ }
                }
                if (patches.length > 0) setScores(writeScores('wz', patches));
            } else {
                setRebuild({ state: 'idle', msg: '' });
            }
        } catch (e) {
            const timeout = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
            setRebuild({ state: 'error', msg: timeout ? '官方历史接口超时，稍后再试' : '补全失败，稍后再试' });
        } finally {
            rebuildBusyRef.current = false;
        }
    };

    // 核对历史排行榜：读我们自己的榜单镜像库（488 周起每周 × 16 段位的 top100 已落库），
    // 按 roleId 找出自己每周的分数/段位/阵容/名次；库里抓过但自己没进前100 → 标记「该周未上榜」
    const runRankSync = async () => {
        if (!auth.isLoggedIn()) {
            setRankSync({ state: 'error', msg: '未登录：战区记录只读，登录后才会写入云端' });
            return;
        }
        if (!roleId || rankSyncBusyRef.current) return;
        // 没绑定库街区时 roleId 会退化成账号 id（手机号/用户名），拿去查库必然查不到
        if (!/^\d{5,9}$/.test(String(roleId)) || /^1[3-9]\d{9}$/.test(String(roleId))) {
            setRankSync({ state: 'error', msg: '先点右上角「同步分数」完成库街区同步，拿到角色 ID 才能核对排行榜' });
            return;
        }
        rankSyncBusyRef.current = true;
        setRankSync({ state: 'running', msg: '正在读我们的榜单库…' });
        try {
            const res = await syncHistoryRanks(roleId);
            if (res.noRole) {
                setRankSync({ state: 'error', msg: `榜单库里没有角色 ${roleId} 的记录（确认绑定的是这个角色）` });
                return;
            }
            setScores(getScores(WZ_SCORE_KEY));
            onChanged && onChanged();
            const bits = [];
            if (res.added) bits.push(`新增 ${res.added} 周`);
            if (res.updated) bits.push(`更新 ${res.updated} 周`);
            if (res.fallback) bits.push(`${res.fallback} 周库里未上榜、用你自己的记录兜底`);
            if (res.missing) bits.push(`${res.missing} 周未上榜（两边都没进前100）`);
            if (res.snapshotWeeks) bits.push(`${res.snapshotWeeks} 周用库街区快照（最新周）`);
            setRankSync({
                state: 'done',
                msg: `已按榜单库同步 ${res.checked} 周${bits.length ? `：${bits.join('，')}` : ''}，镜像库共 ${res.mirrorWeeks || res.weeks} 周`
            });
            return res;
        } catch (e) {
            const msg = e && e.message === '榜单库未初始化'
                ? '榜单库还没初始化：先在 Supabase SQL Editor 执行 supabase/wz_ranks.sql'
                : '核对失败，稍后再试';
            setRankSync({ state: 'error', msg });
        } finally {
            rankSyncBusyRef.current = false;
        }
    };

    // 「补全历史」：拿 uid 去我们自己的榜单库查 488–上周 的名次/分数/总分/阵容，
    // 与站点自己保存的每周记录合并（库里未上榜的周用自己记录兜底，两边都没有才是未上榜）。
    // 全程只读我们的库 + 本地/云端记录，不请求 huaxu 源站。
    const runFullBackfill = async () => {
        if (!roleId) return;
        if (rebuild.state === 'running' || rankSync.state === 'running') return;
        setRebuild({ state: 'done', msg: '按我们的榜单库合并中…' });
        await runRankSync();
        setRebuild({ state: 'done', msg: '' });
    };

    // 登录后自动同步榜单库：有游戏 uid 就直接跑，30 分钟内重复打开不重复请求
    useEffect(() => {
        if (!auth.isLoggedIn() || !roleId) return;
        const rid = String(roleId);
        if (!/^\d{5,9}$/.test(rid) || /^1[3-9]\d{9}$/.test(rid)) return;
        let lastAt = 0;
        try { lastAt = Number(localStorage.getItem(RANK_SYNC_AT_KEY)) || 0; } catch { /* 忽略 */ }
        if (Date.now() - lastAt < 30 * 60 * 1000) return;
        try { localStorage.setItem(RANK_SYNC_AT_KEY, String(Date.now())); } catch { /* 忽略 */ }
        runRankSync();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [roleId, syncStamp]);

    if (zones.length === 0) return (
        <div className="mine-section">
            <div className="mine-section-header">
                <h3>我的战区</h3>
                <StoreChip state={syncState('wz')} />
            </div>
            {rebuild.msg && <div className={`msh-rebuild-msg ${rebuild.state}`}>{rebuild.msg}</div>}
            {rankSync.msg && <div className={`msh-rebuild-msg ${rankSync.state}`}>{rankSync.msg}</div>}
            <div className="mine-skeleton">
                <span className="skeleton" />
                <span className="skeleton" />
                <span className="skeleton" />
            </div>
        </div>
    );

    const latest = scores[0];
    // 表头用通用列名（每周区名/机制不同，区名在行内单元格自描述，避免错位）
    const columns = latest ? latest.zones.map((z, i) => `区${i + 1}`) : zones.map((z, i) => `区${i + 1}`);
    const pending = scores.find(s => String(s.week) === String(pendingWeek));

    return (
        <div className="mine-section">
            <div className="mine-section-header">
                <h3>我的战区</h3>
                <StoreChip state={syncState('wz')} />
                <div className="msh-right">
                    {latest && (
                        <span className="msh-stat">
                            第 {latest.week} 周 <b>{formatNumber(latest.total)}</b>
                            {latest.totalRank > 0
                                ? (latest.totalRank <= 100
                                    ? <em className="msh-rank ok">全榜 #{latest.totalRank}</em>
                                    : <em className="msh-rank">差 {formatNumber(latest.totalDiff)} 进前 100</em>)
                                : <em className="msh-rank">未上榜</em>}
                        </span>
                    )}
                </div>
            </div>
            {rebuild.msg && <div className={`msh-rebuild-msg ${rebuild.state}`}>{rebuild.msg}</div>}
            {rankSync.msg && <div className={`msh-rebuild-msg ${rankSync.state}`}>{rankSync.msg}</div>}
            {scores.length === 0 ? (
                <div className="mine-empty">同步一次分数后，这里会显示本周曲线与每周历史</div>
            ) : !auth.isLoggedIn() ? (
                <div className="mine-empty mine-empty-lock">
                    战区历史记录只存在云端，登录后查看（未登录时不记录、不同步）
                </div>
            ) : (
                <>
            <MyTrendSection zones={zones} syncStamp={syncStamp} />
            <ChallengeSection zones={zones} syncStamp={syncStamp} />
                <ScoreTable
                    rows={collapseRows(roleId
                        ? scores.filter(s => !s.roleId || String(s.roleId) === String(roleId))
                        : scores)}
                    columns={columns}
                    groupCol
                    currentRoleId={roleId}
                    action={roleId ? (
                        <button
                            className="msh-rebuild"
                            onClick={runFullBackfill}
                            disabled={rebuild.state === 'running' || rankSync.state === 'running'}
                            title="拿游戏 UID 去查官方历史接口 + 榜单库：补全每周分数、阵容、名次，没上榜的周标出来"
                        >
                            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                                <path d="M8 2.2a5.8 5.8 0 1 0 5.53 7.55" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                                <path d="M13.4 2v3.6H9.8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                            <span>{rebuild.state === 'running' || rankSync.state === 'running' ? '补全中…' : '补全历史'}</span>
                        </button>
                    ) : null}
                    tip="区排名 #同阵容名次/总人数 · 排名按该周所处段位（传奇/英雄…）计算，总分旁为该段位总榜排名，未进前100显示晋级差距"
                    renderCell={s => (s.missing
                        ? columns.map((c, i) => (
                            <td key={i}>
                                <div className="score-cell">
                                    <span className="score-cell-empty">{i === 0 ? (s.count > 1 ? `${s.count} 周未上榜（没进前100）` : '该周未上榜') : '—'}</span>
                                </div>
                            </td>
                        ))
                        : s.zones.map((z, i) => (
                        <td key={i}>
                            <div className="score-cell">
                                <span className="score-cell-head">
                                    <span className="score-cell-zone">
                                        {z.name}
                                        {z.subZones && z.subZones.length > 0 && (
                                            <span className="score-cell-sub">（{z.subZones.join('/')}）</span>
                                        )}
                                    </span>
                                    {(z.mech || z.monster) && <em className="score-cell-mech" title={z.monster || ''}>{z.mech || z.monster}</em>}
                                </span>
                                <span className="score-cell-val">{formatNumber(z.score)}</span>
                                <ZoneTeam team={z.team} />
                                {z.teamRank
                                    ? <em className="score-cell-rank">#{z.teamRank.rank}/{z.teamRank.total}</em>
                                    : (s.source === 'huaxu-history' || s.source === 'kuro-history'
                                        ? (
                                            <button
                                                className="score-cell-rank off"
                                                title="由官方历史重建，点一下按该周榜单计算同阵容排名"
                                                onClick={() => recalcOneWeek(s.week)}
                                                disabled={rebuild.state === 'running'}
                                            >
                                                {recalcOneRef.current === String(s.week) ? '…' : '重算'}
                                            </button>
                                        )
                                        : (z.score > 0
                                            ? ((s.dbMiss || s.source === 'rank-db')
                                                ? <em className="score-cell-rank warn" title="这周有分数，但没进该段位前100">未进前100</em>
                                                : <em className="score-cell-rank muted" title="这周的分数是库街区同步时的快照，还没和榜单库核对；点「补全历史」核对">未核对</em>)
                                            : <em className="score-cell-rank off">未上榜</em>))}
                            </div>
                        </td>
                    )))}
                    renderTotalRank={s => {
                        if (s.missing) return <em className="score-total-rank off">未上榜</em>;
                        if (!s.totalRank) {
                            if (s.total <= 0) return <em className="score-total-rank off">未上榜</em>;
                            return (s.dbMiss || s.source === 'rank-db')
                                ? <em className="score-total-rank warn" title="这周有分数，但没进该段位前100">未进前100</em>
                                : <em className="score-total-rank muted" title="这周的总分是库街区同步时的快照，还没和榜单库核对；点「补全历史」核对">未核对</em>;
                        }
                        if (s.totalRank <= 100) {
                            return <em className="score-total-rank ok">全榜 #{s.totalRank}</em>;
                        }
                        return <em className="score-total-rank danger">+{formatNumber(s.totalDiff)} 进前100</em>;
                    }}
                    onDelete={setPendingWeek}
                    onTeam={setTeamRecord}
                />
                </>
            )}
            <DeleteConfirmModal
                pending={pendingWeek}
                label={pending ? `第${pending.week}周 · ${pending.groupName || '无段位'}` : ''}
                onConfirm={() => pendingWeek && del(pendingWeek)}
                onClose={() => setPendingWeek(null)}
            />
            <HistoryTeamModal record={teamRecord} onClose={() => setTeamRecord(null)} />
            {scores.length > 0 && (
                <details className="mine-note">
                    <summary>记录规则</summary>
                    <p>历史记录自「手机号登录」后开始记录每周分数；<b>每周日战区结算前</b>进一次网站同步分数（进页面会自动同步，也可点右上角「同步分数」），分数随账号上传云端，换设备登录即可查看。</p>
                </details>
            )}
        </div>
    );
}

// 幻痛囚笼分数（同步即保存，仅展示 + 历史管理）
function PpcScoreSection({ bosses, currentWeek, onChanged, syncStamp }) {
    const [scores, setScores] = useState(getScores(PPC_SCORE_KEY));
    const [pendingWeek, setPendingWeek] = useState(null);

    useEffect(() => { setScores(getScores(PPC_SCORE_KEY)); }, [syncStamp]);

    const del = week => {
        if (!auth.isLoggedIn()) {
            setRebuild({ state: 'error', msg: '未登录：记录只读，登录后才会写入云端' });
            return;
        }
        const next = removeScore('ppc', week);
        setScores(next);
        onChanged && onChanged();
    };

    if (bosses.length === 0) return (
        <div className="mine-section">
            <div className="mine-section-header">
                <h3>我的幻痛</h3>
                <StoreChip state={syncState('ppc')} />
            </div>
            <div className="mine-skeleton">
                <span className="skeleton" />
                <span className="skeleton" />
            </div>
        </div>
    );

    const weekScore = scores.find(s => String(s.week) === String(currentWeek));
    const maxBosses = scores.length ? Math.max(...scores.map(s => (Array.isArray(s.bosses) ? s.bosses.length : 0))) : bosses.length;
    const columns = Array.from({ length: maxBosses }, (_, i) => `Boss${i + 1}`);
    const pending = scores.find(s => String(s.week) === String(pendingWeek));

    return (
        <div className="mine-section">
            <div className="mine-section-header">
                <h3>我的幻痛</h3>
                <StoreChip state={syncState('ppc')} />
                <span className="msh-stat">
                    {weekScore ? <>本周 <b>{formatNumber(weekScore.total)}</b></> : '本周暂无'}
                </span>
            </div>
            {weekScore ? (
                <div className="score-week-card">
                    <div className="score-week-zones">
                        {weekScore.bosses.map((b, i) => (
                            <span className="kuro-sync-item" key={i}>{b.name} {formatNumber(b.score)}</span>
                        ))}
                    </div>
                </div>
            ) : (
                <div className="mine-empty">本周还没有幻痛记录，同步一次分数就会记下来</div>
            )}
            {auth.isLoggedIn() ? (
                <ScoreTable
                    rows={scores.slice(0, 20)}
                    columns={columns}
                    renderCell={s => (s.bosses || []).map((b, i) => <td key={i}>{formatNumber(b.score)}</td>)}
                    onDelete={setPendingWeek}
                />
            ) : (
                <div className="mine-empty mine-empty-lock">
                    幻痛（囚笼）记录只存在云端，登录后查看（未登录时不记录、不同步）
                </div>
            )}
            <DeleteConfirmModal
                pending={pendingWeek}
                label={pending ? `第${pending.week}周` : ''}
                onConfirm={() => pendingWeek && del(pendingWeek)}
                onClose={() => setPendingWeek(null)}
            />
        </div>
    );
}
// 网站账号登录/注册
function WebLoginBlock({ onAuthChange, onOpenLogin }) {
    const [id, setId] = useState('');
    const [pw, setPw] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState('');
    const [user, setUser] = useState(null);
    const [showForgot, setShowForgot] = useState(false);
    const [showLegacy, setShowLegacy] = useState(false); // 老账号密码登录

    useEffect(() => {
        auth.init().then(() => {
            const u = auth.isLoggedIn() ? { id: auth.playerId, name: auth.playerName } : null;
            setUser(u);
            onAuthChange && onAuthChange(u);
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const doLogin = async () => {
        setError('');
        setBusy('登录中…');
        try {
            await auth.login(id.trim(), pw);
            const u = { id: auth.playerId, name: auth.playerName };
            setUser(u);
            onAuthChange && onAuthChange(u);
            setPw('');
        } catch (e) {
            setError(e.message);
        }
        setBusy('');
    };

    const doLogout = () => {
        auth.logout();
        setUser(null);
        onAuthChange && onAuthChange(null);
    };

    return (
        <div className="account-block">
            <div className="account-block-title">
                <span className="step-badge">1</span>
                账号
                <span className={`status-dot${user ? ' on' : ' off'}`} />
                <span className={`status-text${user ? ' on' : ' off'}`}>{user ? '已登录' : '未登录'}</span>
            </div>
            <div className="account-block-desc">一个手机号即可登录，登录时自动绑定库街区；分数保存后自动同步云端</div>
            {!user ? (
                showLegacy ? (
                    <div className="account-form">
                        <div className="login-input-row">
                            <input className="login-input" placeholder="老账号用户名" value={id} onChange={e => setId(e.target.value)} />
                        </div>
                        <div className="login-input-row">
                            <input
                                className="login-input"
                                type="password"
                                placeholder="密码"
                                value={pw}
                                onChange={e => setPw(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') doLogin(); }}
                            />
                        </div>
                        <div className="login-btns">
                            <button className="bind-btn" disabled={!!busy} onClick={doLogin}>{busy || '登录'}</button>
                        </div>
                        <div className="login-links">
                            <button className="login-link" onClick={() => setShowForgot(true)}>忘记密码</button>
                            <button className="login-link" onClick={() => { setShowLegacy(false); setError(''); }}>改用手机号登录</button>
                        </div>
                        <div className="login-error">{error}</div>
                    </div>
                ) : (
                    <div className="account-form">
                        <button className="bind-btn" style={{ width: '100%' }} onClick={() => onOpenLogin && onOpenLogin()}>
                            手机号登录
                        </button>
                        <div className="account-block-desc" style={{ marginTop: 8 }}>首次登录自动创建账号，验证码同时用于库街区</div>
                        <div className="login-links">
                            <button className="login-link" onClick={() => setShowLegacy(true)}>老账号密码登录</button>
                        </div>
                    </div>
                )
            ) : (
                <div className="logged-in-info" style={{ padding: 0 }}>
                    <div className="logged-in-user">
                        <div className="logged-in-name">{user.name || `ID: ${user.id}`}</div>
                        <div className="logged-in-id">{user.id}</div>
                    </div>
                    <div className="logged-in-status">已登录 · 数据云端同步</div>
                    <button className="bind-btn-unbind" onClick={doLogout}>退出登录</button>
                </div>
            )}
            <ForgotPasswordModal onClose={() => setShowForgot(false)} show={showForgot} />
        </div>
    );
}

// 库街区绑定 + 一键同步分数（支持云端恢复绑定）
function KuroBlock({ onSyncData, onBoundChange, authReady, authTick, syncRef }) {
    const [phone, setPhone] = useState('');
    const [boundPhone, setBoundPhone] = useState(getKuroPhone());
    const [code, setCode] = useState('');
    const [countdown, setCountdown] = useState(0);
    const [token, setToken] = useState(getKuroToken());
    const [accountInfo, setAccountInfo] = useState(null); // { roleName, serverName, level, rank }
    const [roles, setRoles] = useState([]);
    const [selRole, setSelRole] = useState(null);
    const [sync, setSync] = useState(null);
    const [busy, setBusy] = useState('');
    const [msg, setMsg] = useState('');
    const autoSyncedRef = useRef(false);
    // 倒计时定时器：组件卸载/解绑时清理，避免泄漏与卸载后 setState
    const countdownTimerRef = useRef(null);
    useEffect(() => () => { if (countdownTimerRef.current) { clearInterval(countdownTimerRef.current); countdownTimerRef.current = null; } }, []);

    const changeToken = t => {
        setToken(t);
        onBoundChange && onBoundChange(!!t);
    };

    // 云端把绑定恢复回来时（换账号/换设备），把本地状态补齐
    useEffect(() => {
        const onBound = () => {
            const t = getKuroToken();
            if (!t || t === token) return;
            changeToken(t);
            const p = getKuroPhone();
            if (p) { setPhone(p); setBoundPhone(p); }
            setMsg('');
        };
        window.addEventListener('huaxu-kuro-bound', onBound);
        return () => window.removeEventListener('huaxu-kuro-bound', onBound);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token]);

    // 登录状态变化：
    // 0. 退出账号：清除有归属的设备绑定（重新登录原账号会从云端恢复）
    // 1. 本地绑定属于其他账号 → 清除（防串号）
    // 2. 属于当前账号（或首次归属）→ 推送云端 + 恢复绑定
    useEffect(() => {
        const localToken = getKuroToken();
        const localPhone = getKuroPhone();
        const boundUser = localStorage.getItem('kurobbs_bound_user');
        const curUser = auth.isLoggedIn() ? auth.playerId : null;

        if (!curUser && boundUser && localToken) {
            clearKuroToken();
            clearKuroPhone();
            localStorage.removeItem('kurobbs_bound_user');
            setPhone('');
            setBoundPhone('');
            changeToken('');
            autoSyncedRef.current = false;
            return;
        }
        if (localToken && curUser && boundUser && boundUser !== curUser) {
            // 设备上的绑定归属另一个网站账号：token 先作废，但手机号留着当线索
            // 服务端登录时会按库街区手机号把两个账号的数据合并，云端会再把 token 发回来
            clearKuroToken();
            localStorage.removeItem('kurobbs_bound_user');
            changeToken('');
            setMsg('已切换到当前账号，正在从云端恢复库街区绑定…');
            return;
        }
        if (curUser && localToken && localPhone) {
            if (!boundUser) localStorage.setItem('kurobbs_bound_user', curUser);
            auth.syncToCloud('kuro_token', localToken);
            auth.syncToCloud('kuro_phone', localPhone);
        }
        if (!token && localToken) {
            localStorage.removeItem(KURO_AUTO_SYNC_KEY);
            changeToken(localToken);
            if (localPhone) {
                setPhone(localPhone);
                setBoundPhone(localPhone);
            }
            setMsg('已自动恢复库街区绑定，正在同步…');
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [authReady, authTick]);

    // 拉取战区/囚笼数据并直接保存（auto=true 为自动同步，静默失败、成功记录时间）
    const fetchScores = async (auto = false) => {
        if (!token || !selRole) return false;
        try {
            const roleId = selRole.roleId;
            const serverId = selRole.serverId || '1000';
            // 先调库街区刷新接口（等同App打开页面）：服务器从游戏拉最新数据，避免拿到缓存旧成绩
            try {
                await refreshKuroData(token, roleId, serverId);
            } catch { /* 刷新失败（频率限制等）则继续用缓存数据 */ }
            const [area, ppc] = await Promise.all([
                getAreaData(token, roleId, serverId),
                getPrisonerCageData(token, roleId, serverId)
            ]);
            const zones = {};
            (((area || {}).areaInfo || {}).stageFightInfoList || []).forEach(s => {
                if (!s.stageName) return;
                const team = [];
                // 子区关卡（buff）：每个 buff 关卡有独立区名/分数/战斗时间/增益（如熵钟异数=猩红冰原+岩流深壑）
                const subs = [];
                ((s.areaBuffFightInfoList) || []).forEach(bf => {
                    if (!bf.buffName) return;
                    subs.push({
                        name: bf.buffName,
                        score: bf.point || 0,
                        fightTime: bf.fightTime || 0,
                        supportBuffs: ((bf.supportBuffList) || []).map(sb => sb.name).filter(Boolean)
                    });
                    ((bf.bodyList) || []).forEach(bodyItem => {
                        const bodyInfo = (bodyItem.bodyInfo) || {};
                        const body = (bodyInfo.body) || {};
                        if (body.bodyName) team.push({ name: body.bodyName, grade: bodyInfo.grade || '', id: body.bodyId || '' });
                    });
                });
                s.subs = subs; // 写回原始数据（本周分数卡片直接渲染子区明细）
                zones[s.stageName] = {
                    score: s.point,
                    team,
                    subs,
                    subZones: subs.map(x => x.name),
                    times: s.totalNum || 0 // 该区本周挑战次数（挑战×分数图表用）
                };
            });
            const bosses = {};
            (((ppc || {}).prisonerCage || {}).bossFightInfoList || []).forEach(b => {
                const name = b.boss && b.boss.name;
                if (name && b.totalPoint) bosses[name] = b.totalPoint;
            });
            let saved = true;
            if (onSyncData) saved = (await onSyncData({
                zones,
                bosses,
                area,
                ppc,
                roleId: selRole.roleId,
                serverId: selRole.serverId || '1000',
                groupName: (area || {}).groupName || '',
                groupLevel: (area || {}).groupLevel || '',
                challengeTimes: ((area || {}).areaInfo || {}).totalChallengeTimes || 0
            })) === true;
            if (saved) {
                // uid 落到云端账号下：换设备登录不用再同步一次库街区
                auth.saveRole(selRole.roleId, selRole.serverId || '1000', selRole.roleName);
                // token 也补一份到云端：定时任务（每天 18:30）要用它去库街区拉分，
                // 覆盖「先绑库街区、后登录账号」这种顺序导致 token 从没上传过的人
                if (token) auth.syncToCloud('kuro_token', token);
                // 真正写入本周记录才记录同步时间并提示成功（周信息未就绪时不节流，下次可再自动同步）
                localStorage.setItem(KURO_AUTO_SYNC_KEY, String(Date.now()));
                if (!auto) setMsg('已同步并保存本周分数');
            } else if (!auto) {
                setMsg('同步成功，但本周周信息尚未就绪，记录暂未保存，请稍后重试');
            }
            return saved;
        } catch (e) {
            if (/过期|风险/.test(e.message)) {
                clearKuroToken();
                changeToken('');
            }
            if (!auto) setMsg(e.message);
            // 把失败原因带回给调用方（顶部按钮要显示同一句，而不是笼统的「未就绪」）
            return { ok: false, error: e.message };
        }
    };
    // 对外暴露同步能力（引导块/卡片"同步分数"按钮调用）
    if (syncRef) syncRef.current = () => fetchScores(false);

    // 进入页面主动同步：绑定 + 角色就绪即拉取（60s 防抖）
    useEffect(() => {
        if (!token || !selRole || autoSyncedRef.current) return;
        autoSyncedRef.current = true;
        const last = parseInt(localStorage.getItem(KURO_AUTO_SYNC_KEY) || '0', 10);
        if (Date.now() - last >= KURO_AUTO_SYNC_INTERVAL) {
            fetchScores(true).then(ok => {
                if (ok) setMsg('已自动同步并保存本周分数');
            });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token, selRole]);

    // 绑定 token 后自动拉取角色列表，默认选中第一个角色
    useEffect(() => {
        if (!token) {
            setRoles([]);
            setSelRole(null);
            setAccountInfo(null);
            return;
        }
        let cancelled = false;
        setBusy('正在获取角色…');
        getKuroRoleList(token).then(list => {
            if (cancelled) return;
            setRoles(list);
            // 默认选中上次用的角色（多号时不至于每次都被第一个角色顶掉）
            const savedId = (auth.getRole() || {}).roleId;
            const first = (savedId && list.find(r => String(r.roleId) === String(savedId))) || list[0] || null;
            setSelRole(first);
            // 选角色即落 uid：不用等同步完成，账号区马上能显示「游戏 UID」
            if (first && first.roleId && auth.saveRole) {
                auth.saveRole(first.roleId, first.serverId || '1000', first.roleName);
            }
            setBusy('');
        }).catch(e => {
            if (cancelled) return;
            setMsg(e.message);
            if (/过期|风险/.test(e.message)) {
                clearKuroToken();
                changeToken('');
            }
            setBusy('');
        });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token]);

    // 角色选中后拉取账号信息（勋阶/等级/头像）
    useEffect(() => {
        if (!token || !selRole) {
            setAccountInfo(null);
            return;
        }
        if (auth.saveRole) auth.saveRole(selRole.roleId, selRole.serverId || '1000', selRole.roleName);
        let cancelled = false;
        getAccountData(token, selRole.roleId, selRole.serverId || '1000').then(res => {
            if (cancelled || !res) return;
            setAccountInfo({
                roleName: res.roleName || selRole.roleName || '',
                serverName: res.serverName || selRole.serverName || '',
                level: res.level || 0,
                rank: res.rank || 0,
                headIconUrl: res.headIconUrl || ''
            });
        }).catch(() => { /* 账号信息获取失败不影响主流程 */ });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token, selRole]);

    const sendCode = async () => {
        if (!/^1[3-9]\d{9}$/.test(phone)) return setMsg('请输入正确的11位手机号');
        setMsg('请完成滑块验证…');
        try {
            const geeTestData = await showGeetestCaptcha();
            setMsg('正在发送验证码…');
            await sendSmsCode(phone, geeTestData);
            setMsg('验证码已发送，请查收短信');
            let n = 60;
            setCountdown(n);
            countdownTimerRef.current = setInterval(() => {
                n -= 1;
                if (n <= 0) { clearInterval(countdownTimerRef.current); countdownTimerRef.current = null; setCountdown(0); } else setCountdown(n);
            }, 1000);
        } catch (e) {
            setMsg(e.message || '验证码发送失败');
        }
    };

    const doBind = async () => {
        if (!code.trim()) return setMsg('请输入短信验证码');
        setBusy('绑定中…');
        try {
            await kuroLogin(phone, code);
            setKuroPhone(phone);
            if (auth.isLoggedIn()) {
                localStorage.setItem('kurobbs_bound_user', auth.playerId);
                auth.syncToCloud('kuro_token', getKuroToken());
                auth.syncToCloud('kuro_phone', phone);
            }
            changeToken(getKuroToken());
            setCode('');
            setMsg('绑定成功，正在获取角色…');
        } catch (e) {
            setMsg(e.message || '绑定失败');
        }
        setBusy('');
    };

    const doSync = () => {
        setBusy('同步分数中…');
        fetchScores(false).finally(() => setBusy(''));
    };

    const doUnbind = () => {
        clearKuroToken();
        clearKuroPhone();
        localStorage.removeItem('kurobbs_bound_user');
        setBoundPhone('');
        if (auth.isLoggedIn()) {
            auth.removeCloud('kuro_token');
            auth.removeCloud('kuro_phone');
        }
        changeToken('');
        autoSyncedRef.current = false;
        setMsg('已解绑库街区');
    };

    const area = sync && sync.area;
    const areaInfo = (area || {}).areaInfo || {};
    const ppc = sync && sync.ppc;
    const ppcInfo = ((ppc || {}).prisonerCage) || {};

    return (
        <div className="account-block">
            <div className="account-block-title">
                <span className="step-badge">2</span>
                库街区
                <span className={`status-dot${token ? ' on' : ' off'}`} />
                <span className={`status-text${token ? ' on' : ' off'}`}>{token ? '已绑定' : '未绑定'}</span>
            </div>
            <div className="account-block-desc">
                {token || auth.isLoggedIn() ? '每周点「同步分数」，一键拉取游戏内战区 / 幻痛数据' : '用手机号登录时自动绑定，无需单独操作'}
            </div>
            {!token ? (
                auth.isLoggedIn() ? (
                <div className="account-form">
                    {boundPhone && (
                        <div className="kuro-bound-hint">
                            该账号已绑定 {boundPhone.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2')}，收验证码即可重新验证（如需换绑请修改手机号）
                        </div>
                    )}
                    <div className="login-input-row">
                        <input
                            className="login-input"
                            type="tel"
                            maxLength="11"
                            placeholder="库街区手机号"
                            value={phone}
                            onFocus={preloadGeetest}
                            onChange={e => setPhone(e.target.value.replace(/\D/g, ''))}
                        />
                    </div>
                    <div className="login-input-row">
                        <input
                            className="login-input"
                            type="text"
                            maxLength="6"
                            placeholder="短信验证码"
                            value={code}
                            onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
                            onKeyDown={e => { if (e.key === 'Enter') doBind(); }}
                        />
                        <button className="code-btn" disabled={countdown > 0} onClick={sendCode}>
                            {countdown > 0 ? `${countdown}秒` : '获取验证码'}
                        </button>
                    </div>
                    <div className="login-btns">
                        <button className="bind-btn" disabled={!!busy} onClick={doBind}>{busy || '绑定登录'}</button>
                    </div>
                </div>
                ) : (
                <div className="account-form">
                    <div className="kuro-bound-hint">
                        不用单独绑定：用手机号登录时，同一个短信验证码会一并完成库街区绑定。
                    </div>
                </div>
                )
            ) : (
                <>
                    <div className="logged-in-info" style={{ padding: 0 }}>
                        <div className="logged-in-user">
                        <div className="logged-in-name">库街区已绑定</div>
                        <div className="logged-in-id">
                            {(accountInfo && accountInfo.roleName) || (selRole ? selRole.roleName || '未知角色' : (busy || '获取角色中…'))}
                            {(accountInfo && accountInfo.serverName) || (selRole ? selRole.serverName || '' : '')}
                        </div>
                        {accountInfo && (
                            <div className="logged-in-rank">
                                {accountInfo.rank ? `勋阶 ${accountInfo.rank}` : `Lv.${accountInfo.level}`}
                                {accountInfo.rank && accountInfo.level ? ` · Lv.${accountInfo.level}` : ''}
                            </div>
                        )}
                        </div>
                        <div className="data-mgmt-btns" style={{ marginTop: 6, justifyContent: 'center' }}>
                            {roles.length > 1 && (
                                <select
                                    className="bind-input"
                                    style={{ maxWidth: 200 }}
                                    value={selRole ? String(selRole.roleId) : ''}
                                    onChange={e => {
                                        const next = roles.find(r => String(r.roleId) === e.target.value) || null;
                                        setSelRole(next);
                                        if (next && auth.saveRole) auth.saveRole(next.roleId, next.serverId || '1000', next.roleName);
                                        setMsg(next ? `已切换到 ${next.roleName || next.roleId}（UID ${next.roleId}），历史记录按该 UID 重新核对` : '');
                                        if (onRoleSwitch) onRoleSwitch();
                                    }}
                                >
                                    {roles.map(r => (
                                        <option key={r.roleId} value={String(r.roleId)}>
                                            {r.roleName || '未知'}（{r.serverName || '?'}）
                                        </option>
                                    ))}
                                </select>
                            )}
                            <button className="bind-btn" disabled={!!busy} onClick={doSync}>{busy || '同步分数'}</button>
                        </div>
                        <div className="kuro-sync-tip">提示：分数不是最新？先在库街区App打开「纷争战区」页面刷新数据，再回来同步</div>
                    </div>
                    <div className="data-mgmt-btns" style={{ marginTop: 10, justifyContent: 'center' }}>
                        <button className="bind-btn-unbind" onClick={doUnbind}>解绑库街区</button>
                    </div>
                </>
            )}
            {msg && <div className="data-mgmt-msg">{msg}</div>}
        </div>
    );
}

// 阵容详情二级弹窗（角色/阶级/元素/职业/武器/辅助机/芯片）
function TeamDetailModal({ stage, onClose }) {
    if (!stage) return null;
    return (
        <Modal
            title={stage.stageName}
            sub={`${stage.description ? stage.description + ' · ' : ''}积分 ${formatNumber(stage.point || 0)} · 波次 ${stage.npcGroup || 0} · 挑战 ${stage.totalNum || 0} 次`}
            onClose={onClose}
            wide
        >
            <div className="team-detail">
                {(stage.areaBuffFightInfoList || []).map((bf, j) => (
                    <div className="team-detail-buff" key={j}>
                        <div className="team-detail-buff-head">
                            <span className="team-detail-buff-name">{bf.buffName || 'Buff'}</span>
                            <span className="team-detail-buff-point">积分 {formatNumber(bf.point || 0)}</span>
                            {bf.fightTime ? <span className="team-detail-buff-time">耗时 {bf.fightTime}s</span> : null}
                        </div>
                        <div className="team-detail-chars">
                            {(bf.bodyList || []).map((bodyItem, k) => {
                                const bodyInfo = bodyItem.bodyInfo || {};
                                const body = bodyInfo.body || {};
                                const weaponInfo = bodyItem.weaponInfo || {};
                                const weapon = weaponInfo.weapon || {};
                                const partner = bodyItem.partnerInfo || {};
                                return (
                                    <div className="team-detail-char" key={k}>
                                        <div className="team-detail-char-head">
                                            {body.iconUrl && <img className="team-detail-avatar" src={body.iconUrl} alt="" loading="lazy" onError={e => { e.currentTarget.style.display = 'none'; }} />}
                                            <div>
                                                <div className="team-detail-char-name">{body.bodyName || '?'}<em>{bodyInfo.grade || ''}</em></div>
                                                <div className="team-detail-char-sub">{body.roleName || ''} · {body.career || ''} · {body.element || ''}</div>
                                            </div>
                                        </div>
                                        <div className="team-detail-rows">
                                            {weapon.name && <div className="team-detail-row">武器：{weapon.name}{weaponInfo.overRunLevel ? `（超频${weaponInfo.overRunLevel}）` : ''}</div>}
                                            {partner.name && <div className="team-detail-row">辅助机：{partner.name}{partner.gradeStr ? `（${partner.gradeStr}）` : ''}</div>}
                                            {(bodyItem.chipSuitInfoList || []).length > 0 && (
                                                <div className="team-detail-row">芯片：{(bodyItem.chipSuitInfoList || []).map(c => `${c.name}${c.num || ''}`).join(' · ')}</div>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                ))}
            </div>
        </Modal>
    );
}

// 我的阵容 vs 榜单对比弹窗（按段位自动匹配难度，可切换，核心=同阵容组内完整对比）
function MyRankCompareModal({ stage, myGroupName, myGroupLevel, roleId, serverId, onClose }) {
    const [difficulty, setDifficulty] = useState(() => matchDifficulty(myGroupName, myGroupLevel));
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [abilityMap, setAbilityMap] = useState({});
    const listRef = useRef(null);
    const mineRef = useRef(null);

    const scrollToMine = () => {
        if (mineRef.current) {
            mineRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    };

    // 按难度加载榜单数据（内存缓存 60s）
    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        loadWarzone(difficulty, null).then(res => {
            if (cancelled) return;
            setData({ rankings: res.rankings || [], zones: (res.warzone && res.warzone.area && res.warzone.area.zones) || [] });
            setLoading(false);
        }).catch(() => {
            if (!cancelled) { setLoading(false); setData(null); }
        });
        return () => { cancelled = true; };
    }, [difficulty]);

    // 拉取我的角色战力（roleIndex.fightAbility）
    useEffect(() => {
        const token = getKuroToken();
        if (!token || !roleId) return;
        let cancelled = false;
        getRoleIndexData(token, roleId, serverId || '1000').then(res => {
            if (cancelled) return;
            const map = {};
            ((res || {}).characterList || []).forEach(c => {
                if (c.bodyId != null) map[String(c.bodyId)] = c.fightAbility || 0;
            });
            setAbilityMap(map);
        }).catch(() => { /* 战力拉取失败不阻断 */ });
        return () => { cancelled = true; };
    }, []);

    if (!stage) return null;

    const rankings = data ? data.rankings : [];
    const zones = data ? data.zones : [];
    const zone = zones.find(z => z.name === stage.stageName);
    const myScore = stage.point || 0;

    // 我的阵容（角色 bodyId + 阶级→rank 数字 + 头像）
    const myChars = [];
    ((stage.areaBuffFightInfoList) || []).forEach(bf => {
        ((bf.bodyList) || []).forEach(bodyItem => {
            const bodyInfo = bodyItem.bodyInfo || {};
            const body = bodyInfo.body || {};
            if (body.bodyName) {
                myChars.push({
                    id: body.bodyId || body.bodyName,
                    characterName: body.bodyName,
                    rank: GRADE_TO_RANK[bodyInfo.grade] || 0,
                    icon: body.iconUrl || ''
                });
            }
        });
    });
    const myKey = getTeamKey(myChars);

    // 该难度下榜单该区所有分数（降序）
    const zoneScores = rankings
        .map(r => (r.zones || []).find(z => zone && z.id === zone.id))
        .filter(zd => zd && zd.score > 0)
        .map(zd => zd.score)
        .sort((a, b) => b - a);

    const myRank = myScore > 0 ? zoneScores.filter(s => s > myScore).length + 1 : 0;
    const totalOnBoard = zoneScores.length;
    const gate100 = totalOnBoard >= 100 ? zoneScores[99] : (totalOnBoard > 0 ? zoneScores[totalOnBoard - 1] : 0);
    const diff100 = myScore > 0 && gate100 > 0 ? gate100 - myScore : 0;

    // 同阵容组（阵容排行核心：同阵容独立排名）
    let myGroup = null;
    let myGroupRank = 0;
    let mergedPlayers = [];
    if (zone && myChars.length > 0) {
        const teams = computeRankingGroups(rankings, zone.id, '');
        myGroup = teams.find(t => getTeamKey(t.chars) === myKey) || null;
        if (myGroup) {
            // 把我一并插入同阵容榜单（分数+战力），按分数排序
            mergedPlayers = [
                ...myGroup.players,
                {
                    id: 'mine',
                    name: '我',
                    portrait: '',
                    score: myScore,
                    chars: myChars.map(c => ({
                        characterName: c.characterName,
                        rank: c.rank,
                        bp: abilityMap[String(c.id)] || 0,
                        icon: c.icon
                    })),
                    mine: true
                }
            ]
                .filter(p => p.score > 0)
                .sort((a, b) => b.score - a.score);
            myGroupRank = mergedPlayers.findIndex(p => p.mine) + 1;
        }
    }

    // 难度切换（同段位组内上下移动：如 传奇80-120 只有 16，则跳到相邻段位组）
    const curIdx = DIFFICULTY_OPTIONS.findIndex(o => o.value === String(difficulty));
    const canUp = curIdx > 0;
    const canDown = curIdx < DIFFICULTY_OPTIONS.length - 1;
    const isMyTier = matchDifficulty(myGroupName, myGroupLevel) === String(difficulty);

    return (
        <Modal title={stage.stageName} sub={`我的分数 ${formatNumber(myScore)} · 阵容对比`} onClose={onClose} wide>
            <div className="rank-compare">
                <div className="rank-compare-head">
                    <div className="rank-compare-diff">
                        <button className="rank-compare-switch" disabled={!canUp} onClick={() => canUp && setDifficulty(DIFFICULTY_OPTIONS[curIdx - 1].value)}>↑ 更高</button>
                        <span className={`rank-compare-diff-label${isMyTier ? ' mine' : ''}`}>
                            {getDifficultyLabel(difficulty)}
                            {isMyTier ? '（我的段位）' : ''}
                        </span>
                        <button className="rank-compare-switch" disabled={!canDown} onClick={() => canDown && setDifficulty(DIFFICULTY_OPTIONS[curIdx + 1].value)}>更低 ↓</button>
                    </div>
                </div>

                {loading ? (
                    <div className="score-input-label">加载榜单中…</div>
                ) : !data ? (
                    <div className="rank-compare-note">榜单加载失败，请稍后重试</div>
                ) : (
                    <>
                        <div className="rank-compare-stats">
                            <div className="rank-compare-stat">
                                <span className="rank-compare-num">{myGroupRank > 0 ? `#${myGroupRank}` : '--'}</span>
                                <span className="rank-compare-label">同阵容榜单（共 {mergedPlayers.length} 人）</span>
                            </div>
                            <div className="rank-compare-stat">
                                <span className="rank-compare-num">{formatNumber(gate100)}</span>
                                <span className="rank-compare-label">该段位前100门槛</span>
                            </div>
                            <div className="rank-compare-stat">
                                <span className={`rank-compare-num${diff100 > 0 ? ' danger' : ' ok'}`}>
                                    {diff100 > 0 ? `+${formatNumber(diff100)}` : myScore > 0 ? '已晋级' : '--'}
                                </span>
                                <span className="rank-compare-label">{diff100 > 0 ? '晋级前100还差' : '晋级状态'}</span>
                            </div>
                        </div>
                        <div className="rank-compare-note">
                            对比榜单仅收录排行榜前 100 出现过的阵容组合（共 {totalOnBoard} 人上榜）
                        </div>

                        <div className="rank-compare-team">
                            <div className="rank-compare-team-title">我的阵容</div>
                            <div className="history-team-chars">
                                {myChars.map((c, i) => (
                                    <span className="week-char" key={i}>
                                        {c.characterName || '?'}
                                        {c.rank > 0 && <em>{getQualityInfo(c.rank)}</em>}
                                        {abilityMap[String(c.id)] > 0 && <b className="week-char-bp">{formatScoreCompact(abilityMap[String(c.id)])}</b>}
                                    </span>
                                ))}
                            </div>
                        </div>

                        {myGroup ? (
                            <div className="rank-compare-team">
                                <div className="rank-compare-team-title">
                                    同阵容排名 <span className="rank-compare-group-rank">#{myGroupRank} / {myGroup.players.length} 人</span>
                                    {myGroupRank > 0 && (
                                        <button className="rank-compare-jump" onClick={scrollToMine}>定位我的排名</button>
                                    )}
                                </div>
                                <div className="rank-compare-group-info">
                                    <span>组内最高 <b>{formatNumber(myGroup.players[0].score)}</b></span>
                                    {myScore > 0 && (
                                        <span className={myGroup.players[0].score - myScore > 0 ? 'rank-compare-worse' : 'rank-compare-better'}>
                                            {myGroup.players[0].score - myScore > 0 ? `比最高分少 ${formatNumber(myGroup.players[0].score - myScore)}` : '已达组内最高'}
                                        </span>
                                    )}
                                </div>
                                <div className="team-rank-list" ref={listRef}>
                                    {mergedPlayers.map((p, i) => (
                                        <div
                                            className={`team-rank-item${p.mine ? ' mine-row' : ''}`}
                                            key={p.id}
                                            ref={p.mine ? mineRef : undefined}
                                        >
                                            <span className={`team-rank-pos${i < 3 ? ` team-rank-pos-top${i + 1}` : ''}`}>{i + 1}</span>
                                            {p.portrait && <img className="team-rank-avatar" src={getImageUrl(p.portrait)} alt="" onError={e => { e.currentTarget.style.display = 'none'; }} />}
                                            <div className="team-rank-info">
                                                <span className={`team-rank-name${p.mine ? ' mine-name' : ''}`}>{p.mine ? '我' : p.name}</span>
                                                <div className="team-rank-chars">
                                                    {p.chars.map((c, j) => (
                                                        <span className="team-rank-char" key={j}>
                                                            {c.icon && <img className="team-rank-char-icon" src={String(c.icon).startsWith('http') ? c.icon : getImageUrl(c.icon)} alt="" onError={e => { e.currentTarget.style.display = 'none'; }} />}
                                                            <span className="team-rank-char-name">{c.characterName}</span>
                                                            {c.rank > 0 && <em className="team-rank-char-rank">{getQualityInfo(c.rank)}</em>}
                                                            <span className="team-rank-bp">{c.bp ? formatScoreCompact(c.bp) : '--'}</span>
                                                        </span>
                                                    ))}
                                                </div>
                                            </div>
                                            <span className="team-rank-score">{formatNumber(p.score)}</span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        ) : (
                            <div className="rank-compare-note">
                                该难度下未找到我的阵容组合——可以切换「更高/更低」段位查看
                            </div>
                        )}

                        {diff100 > 0 && (
                            <div className="rank-compare-tip">
                                提示：战双三区都需要高练度阵容，单区练度高无法进前 100。提升{zone ? '该区' : '各区'}练度（阶级/武器/共鸣）是关键
                            </div>
                        )}
                    </>
                )}
            </div>
        </Modal>
    );
}

// 本周分数卡片（同步结果独立展示，阵容在二级弹窗）
function WeekScoreCard({ area, ppc, roleId, serverId, trend, showTrendBtn, showSyncBtn, onSync, zones }) {
    const [activeStage, setActiveStage] = useState(null);
    const [compareStage, setCompareStage] = useState(null);
    const [showTrend, setShowTrend] = useState(false);
    const areaInfo = (area || {}).areaInfo || {};
    const ppcInfo = ((ppc || {}).prisonerCage) || {};
    const areaEv = evaluateWzScore(areaInfo.totalPoint || 0);
    const myGroupName = (area || {}).groupName || '';
    const myGroupLevel = (area || {}).groupLevel || '';
    // 数字就位动画：总分/挑战次数从 0 滚动到最终值（仪表盘就位感）
    const areaTotal = useCountUp(areaInfo.totalPoint || 0);
    const areaTimes = useCountUp(areaInfo.totalChallengeTimes || 0);
    // 幻痛总分：接口偶尔不返回 totalPoint，用各 boss 分数求和兜底
    const ppcSum = ((ppcInfo.bossFightInfoList) || []).reduce((n, b) => n + (b.totalPoint || 0), 0);
    const ppcTotal = useCountUp(ppcInfo.totalPoint || ppcSum);
    const ppcTimes = useCountUp(ppcInfo.totalChallengeTimes || 0);
    // 早退必须放在所有 hook 之后，否则登录后数据到达会让 hook 数量变化（React #310）
    if (!area && !ppc) return null;

    return (
        <div className="mine-section week-score-card">
            <div className="mine-section-header">
                <h3>本周分数</h3>
                <div className="week-card-actions">
                    {showSyncBtn && (
                        <button className="week-trend-btn week-sync-btn" onClick={() => onSync && onSync()}>同步分数</button>
                    )}
                    {showTrendBtn && trend && (
                        <button className="week-trend-btn" onClick={() => setShowTrend(true)}>趋势</button>
                    )}
                </div>
            </div>
            <div className="week-card-grid">
                {area && (
                    <div className="week-card-block">
                        <div className="week-card-title">
                            纷争战区
                            {area.groupName && <span className="week-card-group">{String(area.groupName).trim()}{area.groupLevel ? `（${String(area.groupLevel).replace(/\s+/g, '')}）` : ''}</span>}
                        </div>
                        <div className="week-card-stats">
                            <div className="week-stat">
                                <span className="week-stat-num">{formatNumber(areaTotal)}</span>
                                <span className="week-stat-label">总分</span>
                            </div>
                            <div className="week-stat">
                                <span className="week-stat-num">{areaTimes}</span>
                                <span className="week-stat-label">挑战次数</span>
                            </div>
                            <div className={`eval-tag eval-level-${areaEv.level}`}>{areaEv.text}</div>
                        </div>
                        <div className="week-zones">
                            {(areaInfo.stageFightInfoList || []).map((s, i) => (
                                <div className="week-zone" key={i}>
                                    <div className="week-zone-head">
                                        <div className="week-zone-top">
                                            <span className="week-zone-name">{s.stageName}</span>
                                            {s.description ? <span className="week-zone-mech">{s.description}</span> : null}
                                            <span className="week-zone-score">{formatNumber(s.point || 0)}</span>
                                        </div>
                                        <div className="week-zone-foot">
                                            <div className="week-zone-tags">
                                                {s.totalNum ? <span className="week-zone-wave">挑战 {s.totalNum} 次</span> : null}
                                                {s.npcGroup ? <span className="week-zone-wave">波次 {s.npcGroup}</span> : null}
                                            </div>
                                            {(s.areaBuffFightInfoList || []).length > 0 && (
                                                <button className="week-team-btn" onClick={() => setActiveStage(s)}>阵容</button>
                                            )}
                                            <button className="week-team-btn week-compare-btn" onClick={() => setCompareStage(s)}>对比榜单</button>
                                        </div>
                                    </div>
                                    {s.subs && s.subs.length > 0 && (
                                        <div className="week-zone-subs">
                                            {s.subs.map((sub, k) => (
                                                <span className="week-zone-sub-item" key={k}>
                                                    {sub.name} {formatNumber(sub.score)}分
                                                    {sub.fightTime ? <em>· {sub.fightTime}min</em> : null}
                                                </span>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                )}
                {ppc && (
                    <div className="week-card-block">
                        <div className="week-card-title">幻痛囚笼</div>
                        <div className="week-card-stats">
                            <div className="week-stat">
                                <span className="week-stat-num">{formatNumber(ppcTotal)}</span>
                                <span className="week-stat-label">总分</span>
                            </div>
                            <div className="week-stat">
                                <span className="week-stat-num">{ppcTimes}</span>
                                <span className="week-stat-label">挑战次数</span>
                            </div>
                        </div>
                        <div className="week-zones">
                            {(ppcInfo.bossFightInfoList || []).map((b, i) => (
                                <div className="week-zone" key={i}>
                                    <div className="week-zone-head">
                                        <div className="week-zone-top">
                                            <span className="week-zone-name">{(b.boss && b.boss.name) || `Boss${i + 1}`}</span>
                                            <span className="week-zone-score">{formatNumber(b.totalPoint || 0)}</span>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
            <TeamDetailModal stage={activeStage} onClose={() => setActiveStage(null)} />
            <MyRankCompareModal
                stage={compareStage}
                myGroupName={myGroupName}
                myGroupLevel={myGroupLevel}
                roleId={roleId}
                serverId={serverId}
                onClose={() => setCompareStage(null)}
            />
            {showTrend && trend && (
                <Modal title="本周分数趋势" onClose={() => setShowTrend(false)}>
                    <div className="trend-grid trend-modal-grid">
                        <CurveChart title="今日按时趋势" data={trend.todayData} zones={trend.zoneList} mode="today" hasData={trend.hasToday} showTotal compact />
                        <CurveChart title="本周按天趋势（周一~周日）" data={trend.dayData} zones={trend.zoneList} mode="week" hasData={trend.hasWeek} showTotal compact />
                    </div>
                </Modal>
            )}
        </div>
    );
}

// 账号卡片：一行摘要（是谁 / 库街区绑没绑 / 主操作），细节收进「详情」折叠里
function AccountSection({ onSyncData, onAuthChange, onBoundChange, authReady, authTick, syncRef, onRoleSwitch, onOpenLogin }) {
    const loggedIn = auth.isLoggedIn();
    const name = (loggedIn && (auth.playerName || auth.playerId)) || '未登录';
    const kuroPhone = getKuroPhone();
    const role = auth.getRole ? auth.getRole() : null;
    return (
        <div className="mine-section mine-account" id="mine-account">
            <div className="ma-row">
                <div className={`ma-avatar${loggedIn ? ' on' : ''}`}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                        <circle cx="12" cy="8" r="3.6" />
                        <path d="M4.5 20.5c0-3.9 3.4-6.3 7.5-6.3s7.5 2.4 7.5 6.3" />
                    </svg>
                </div>
                <div className="ma-info">
                    <div className="ma-name">{name}</div>
                    <div className="ma-sub">
                        {loggedIn
                            ? <span>账号 ID {auth.playerId}</span>
                            : <span>登录后分数自动备份，换设备也能看历史</span>}
                        {role && role.roleId && (
                            <span
                                className="ma-uid"
                                title="游戏内 UID：排行榜只认这个号，点一下复制"
                                onClick={() => {
                                    navigator.clipboard && navigator.clipboard.writeText(String(role.roleId)).catch(() => {});
                                }}
                            >
                                游戏 UID {role.roleId}{role.roleName ? ` · ${role.roleName}` : ''}
                            </span>
                        )}
                        <span className={`ma-badge${kuroPhone ? ' on' : ''}`}>
                            库街区 {kuroPhone ? maskPhone(kuroPhone) : '未绑定'}
                        </span>
                    </div>
                </div>
                <div className="ma-actions">
                    {loggedIn
                        ? <button className="ma-btn ghost" onClick={onOpenLogin}>切换账号</button>
                        : <button className="ma-btn" onClick={onOpenLogin}>手机号登录</button>}
                </div>
            </div>
            {loggedIn && (
                <details className="ma-more">
                    <summary><span>账号与绑定详情</span><em>换绑 · 数据管理</em></summary>
                    <div className="account-grid">
                        <WebLoginBlock onAuthChange={onAuthChange} onOpenLogin={onOpenLogin} />
                        <KuroBlock onSyncData={onSyncData} onBoundChange={onBoundChange} onRoleSwitch={onRoleSwitch} authReady={authReady} authTick={authTick} syncRef={syncRef} />
                    </div>
                </details>
            )}
        </div>
    );
}
// 忘记密码弹窗（库街区验证码验证身份 → 重置；手机号脱敏展示，发码走后端）
function ForgotPasswordModal({ show, onClose }) {
    const [username, setUsername] = useState('');
    const [phoneMasked, setPhoneMasked] = useState('');
    const [code, setCode] = useState('');
    const [newPw, setNewPw] = useState('');
    const [countdown, setCountdown] = useState(0);
    const [busy, setBusy] = useState('');
    const [msg, setMsg] = useState('');
    // 倒计时定时器：弹窗关闭/组件卸载时清理
    const countdownTimerRef = useRef(null);
    useEffect(() => () => { if (countdownTimerRef.current) { clearInterval(countdownTimerRef.current); countdownTimerRef.current = null; } }, []);
    useEffect(() => { if (show) preloadGeetest(); }, [show]);

    if (!show) return null;
    const step = phoneMasked ? 1 : 0;

    const lookUp = async () => {
        setMsg('');
        setBusy('查询中…');
        try {
            const masked = await auth.getResetPhone(username.trim());
            setPhoneMasked(masked);
            setMsg(`该账号已绑定库街区 ${masked}`);
        } catch (e) {
            setMsg(e.message);
        }
        setBusy('');
    };

    const sendCode = async () => {
        setMsg('请完成滑块验证…');
        try {
            const geeTestData = await showGeetestCaptcha();
            setMsg('正在发送验证码…');
            await auth.sendResetCode(username.trim(), geeTestData);
            setMsg('验证码已发送，请查收短信');
            let n = 60;
            setCountdown(n);
            countdownTimerRef.current = setInterval(() => {
                n -= 1;
                if (n <= 0) { clearInterval(countdownTimerRef.current); countdownTimerRef.current = null; setCountdown(0); } else setCountdown(n);
            }, 1000);
        } catch (e) {
            setMsg(e.message || '验证码发送失败');
        }
    };

    const doReset = async () => {
        setMsg('');
        if (!code.trim()) return setMsg('请输入短信验证码');
        if (!/^.{6,20}$/.test(newPw)) return setMsg('新密码需为6-20位');
        setBusy('重置中…');
        try {
            await auth.resetPassword(username.trim(), code.trim(), newPw);
            setMsg('密码已重置，请重新登录');
            setTimeout(() => onClose(), 1500);
        } catch (e) {
            setMsg(e.message);
        }
        setBusy('');
    };

    return (
        <Modal title="找回密码" sub="通过库街区短信验证码验证身份" onClose={onClose}>
            <div className="forgot-form">
                <div className="login-input-row">
                    <input className="login-input" placeholder="用户名" value={username} onChange={e => setUsername(e.target.value)} disabled={step === 1} />
                </div>
                {step === 0 ? (
                    <div className="login-btns">
                        <button className="bind-btn" disabled={!!busy} onClick={lookUp}>{busy || '下一步'}</button>
                    </div>
                ) : (
                    <>
                        <div className="login-input-row">
                            <input className="login-input" type="text" maxLength="6" placeholder="短信验证码" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} />
                            <button className="code-btn" disabled={countdown > 0} onClick={sendCode}>
                                {countdown > 0 ? `${countdown}秒` : '获取验证码'}
                            </button>
                        </div>
                        <div className="login-input-row">
                            <input className="login-input" type="password" placeholder="新密码（6-20位）" value={newPw} onChange={e => setNewPw(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') doReset(); }} />
                        </div>
                        <div className="login-btns">
                            <button className="bind-btn" disabled={!!busy} onClick={doReset}>{busy || '重置密码'}</button>
                        </div>
                    </>
                )}
                {msg && <div className="login-hint">{msg}</div>}
            </div>
        </Modal>
    );
}

// 我的页面（引导 / 登录 / 同步 / 分数录入 / 关注 / 数据管理）
export default function MinePage() {
    const [follows, setFollows] = useState(getFollows());
    const [wzZones, setWzZones] = useState([]);
    const [ppcBosses, setPpcBosses] = useState([]);
    const [wzWeek, setWzWeek] = useState(null);
    const [ppcWeek, setPpcWeek] = useState(null);
    const [syncStamp, setSyncStamp] = useState(0);
    const [syncData, setSyncData] = useState(() => {
        try { return JSON.parse(localStorage.getItem(LAST_SYNC_KEY)) || null; } catch { return null; }
    });
    const [user, setUser] = useState(null);
    const [authReady, setAuthReady] = useState(false);
    const [authTick, setAuthTick] = useState(0);
    const [kuroBound, setKuroBound] = useState(!!getKuroToken());

    // 云端恢复/清除绑定时同步顶部的「已绑定/未绑定」状态
    useEffect(() => {
        const onBound = () => setKuroBound(!!getKuroToken());
        window.addEventListener('huaxu-kuro-bound', onBound);
        return () => window.removeEventListener('huaxu-kuro-bound', onBound);
    }, []);
    const [weekSaved, setWeekSaved] = useState(false);

    // 同步即保存：库街区同步成功后直接写入本周记录（本地 + 云端）
    // 同时按段位拉取榜单，计算各区「同阵容同阶级」排名存入历史
    // 返回是否真正落库了本周记录（供 fetchScores 决定提示/节流，避免"周信息未就绪"时误报成功）
    const saveSyncedScores = async data => {
        if (data && !auth.isLoggedIn()) {
            // 未登录不落盘：战区/囚笼记录只存在云端，否则本地和云端会各有一份、越用越乱
            setSyncData(null);
            localStorage.removeItem(LAST_SYNC_KEY);
            return false;
        }
        if (!data) {
            setSyncData(null);
            localStorage.removeItem(LAST_SYNC_KEY);
            return false;
        }
        const { zones, bosses, groupName, groupLevel, challengeTimes } = data;
        let savedWz = false;
        let savedPpc = false;
        if (zones && wzWeek && Object.keys(zones).length) {
            let zoneScores = Object.entries(zones).map(([name, v]) =>
                typeof v === 'number'
                    ? { name, score: v, team: [], times: 0 }
                    : { name, score: v.score, team: v.team || [], times: v.times || 0 }
            );
            const total = zoneScores.reduce((a, z) => a + z.score, 0);

            // 排名计算（按我的段位匹配难度；diff 存入记录供历史展示/重算识别）
            const res = await computeWzRanks(zoneScores, total, groupName, groupLevel, null);
            zoneScores = res.zoneScores;
            const { totalRank, totalDiff, diff } = res;

            // 写盘走「读-合并-写」：不会因为并发的补齐/重算 effect 抢快照而丢周
            const myRoleId = String(
                (data && data.roleId) || (auth.getRole() || {}).roleId || ''
            );
            writeScores('wz', [{
                week: wzWeek,
                diff,
                groupName: groupName || '',
                groupLevel: groupLevel || '',
                challengeTimes: challengeTimes || 0,
                zones: zoneScores,
                total,
                totalRank: totalRank > 0 ? totalRank : 0,
                totalDiff: totalDiff > 0 ? totalDiff : 0,
                timestamp: Date.now(),
                roleId: myRoleId
            }], { roleId: myRoleId });
            savedWz = true;
            // 每周快照入库：这一周结算前会反复更新，结算后服务端锁定只读
            pushWeekSnapshot({
                week: wzWeek, diff, zones: zoneScores, total, roleId: myRoleId
            }, (auth.getRole() || {}).roleName || '');

            // 本周按时采样（换周清理；挑战次数或分数变化都记点——挑战×分数图表的数据源）
            try {
                let today = JSON.parse(localStorage.getItem(TODAY_SAMPLES_KEY)) || [];
                const monday = getMondayStart();
                today = today.filter(s => s.t >= monday);
                const sample = {
                    t: Date.now(),
                    zones: zoneScores.map(z => z.score),
                    total,
                    challengeTimes: challengeTimes || 0,      // 总挑战次数
                    zoneTimes: zoneScores.map(z => z.times || 0) // 各区挑战次数
                };
                const lastS = today[today.length - 1];
                if (!lastS || lastS.challengeTimes !== sample.challengeTimes || lastS.total !== sample.total || JSON.stringify(lastS.zones) !== JSON.stringify(sample.zones)) {
                    today.push(sample);
                    localStorage.setItem(TODAY_SAMPLES_KEY, JSON.stringify(today.slice(-50)));
                }
            } catch { /* 采样失败忽略 */ }
        }
        if (bosses && ppcWeek && Object.keys(bosses).length) {
            const bossScores = Object.entries(bosses).map(([name, score]) => ({ name, score }));
            const total = bossScores.reduce((a, b) => a + b.score, 0);
            writeScores('ppc', [{ week: ppcWeek, bosses: bossScores, total, timestamp: Date.now() }]);
            savedPpc = true;
        }
        setWeekSaved(true);
        setSyncStamp(n => n + 1);
        const lastSync = { area: data.area, ppc: data.ppc, roleId: data.roleId, serverId: data.serverId };
        setSyncData(lastSync);
        try { localStorage.setItem(LAST_SYNC_KEY, JSON.stringify(lastSync)); } catch { /* 本地缓存失败忽略 */ }
        return savedWz || savedPpc;
    };

    useEffect(() => {
        auth.init().then(() => {
            setUser(auth.isLoggedIn() ? { id: auth.playerId, name: auth.playerName } : null);
            setAuthReady(true);
            // init 里会把云端记录拉回本地；拉完把离线期间攒下的写盘补传，再重读
            flushPendingScores().catch(() => {}).finally(() => setSyncStamp(v => v + 1));
        });
    }, []);

    // 计算"本周分数是否已保存"（供引导卡状态显示）
    useEffect(() => {
        if (!wzWeek) return;
        const scores = getScores(WZ_SCORE_KEY);
        setWeekSaved(scores.some(s => String(s.week) === String(wzWeek)));
    }, [wzWeek]);

    // 轻量加载当前战区/幻痛数据（区名/怪名）；走内存缓存避免重复请求
    useEffect(() => {
        (async () => {
            try {
                const result = await fetchJson(apiUrl('/servers/cn/warzone/current/16'));
                if (result.data && result.data.warzone) {
                    setWzWeek(result.data.warzone.activity);
                    setWzZones(result.data.warzone.area.zones.map(z => ({
                        name: z.name, description: z.description, buffs: z.buffs
                    })));
                }
            } catch { /* 忽略 */ }
        })();
        (async () => {
            try {
                const result = await fetchJson(apiUrl('/servers/cn/ppc/current/4', 'ranking=true'));
                if (result.data && result.data.ppc) {
                    setPpcWeek(result.data.ppc.activity);
                    setPpcBosses((result.data.ppc.bosses || []).map(b => ({ name: b.name })));
                }
            } catch { /* 忽略 */ }
        })();
    }, []);

    const clearFollows = () => {
        if (confirm('确定清空关注？')) {
            saveFollows([]);
            setFollows([]);
        }
    };

    const isMobile = useMediaQuery(MOBILE_QUERY);
    const trend = useTrendData(wzZones, syncStamp);
    const [loginModal, setLoginModal] = useState(null); // null | 'login'
    const [guideMsg, setGuideMsg] = useState('');
    const syncScoreRef = useRef(null); // 库街区同步函数（KuroBlock 注册）

    // 所有「同步分数」入口都走这里：
    // 没登录 / 没绑定 / 绑定还在恢复时，必须先给出明确反馈，而不是点了没反应
    const requestSync = () => {
        if (!user) {
            setGuideMsg('请先完成第 1 步：手机号登录（同一个验证码会自动绑定库街区）');
            setLoginModal('login');
            return;
        }
        if (!kuroBound) {
            setGuideMsg('库街区还没绑定，用手机号重新登录一次即可自动完成绑定');
            setLoginModal('login');
            return;
        }
        if (!syncScoreRef.current) {
            setGuideMsg('库街区绑定还在恢复中，请稍等几秒再点一次');
            return;
        }
        // 点了必须有反馈：按钮旁边立刻出「同步中」，结果出来再替换成结论
        setGuideMsg('正在同步库街区分数…');
        Promise.resolve()
            .then(() => syncScoreRef.current())
            .then(saved => {
                setGuideMsg(saved === true
                    ? '已同步：本周分数已保存到历史记录'
                    : (saved && saved.error
                        ? `同步失败：${saved.error}`
                        : '同步完成，但本周周信息还没就绪，稍后再点一次'));
            })
            .catch(e => {
                setGuideMsg((e && e.message) ? `同步失败：${e.message}` : '同步失败，稍后再试');
            });
    };
    const removeFollow = id => {
        const next = follows.filter(f => String(f.id) !== String(id));
        saveFollows(next);
        setFollows(next);
    };

    const headActionLabel = !user ? '手机号登录' : (!kuroBound ? '补绑库街区' : (weekSaved ? '重新同步' : '同步分数'));

    return (
        <div className="mine-page">
            <div className="page-head mine-head">
                <div className="page-head-main">
                    <h1 className="page-title">我的</h1>
                    <div className="page-meta">
                        <span className={kuroBound ? 'meta-state on' : 'meta-state'}>{kuroBound ? '库街区已绑定' : '库街区未绑定'}</span>
                        {wzWeek ? <><span className="meta-sep">·</span><span>第 {wzWeek} 周</span></> : null}
                    </div>
                </div>
                {user && (
                    <button className={`head-sync-btn${weekSaved ? ' done' : ''}`} onClick={requestSync}>{headActionLabel}</button>
                )}
            </div>

            <OnboardStrip
                phone={getKuroPhone()}
                loggedIn={!!user}
                kuroBound={kuroBound}
                authReady={authReady}
            />
            {guideMsg && <div className="mine-toast">{guideMsg}</div>}

            <AccountSection
                onSyncData={saveSyncedScores}
                onAuthChange={u => { setUser(u); setAuthTick(t => t + 1); }}
                onBoundChange={setKuroBound}
                authReady={authReady}
                authTick={authTick}
                syncRef={syncScoreRef}
                onRoleSwitch={() => setSyncStamp(v => v + 1)}
                onOpenLogin={() => setLoginModal('login')}
            />

            <WeekScoreCard
                area={syncData ? syncData.area : null}
                ppc={syncData ? syncData.ppc : null}
                roleId={syncData ? syncData.roleId : null}
                serverId={syncData ? syncData.serverId : null}
                zones={wzZones}
                trend={trend}
                showTrendBtn={isMobile}
                showSyncBtn={isMobile && kuroBound}
                onSync={requestSync}
            />

            <div id="mine-scores">
                <WzScoreSection
                    zones={wzZones}
                    syncStamp={syncStamp}
                    roleId={(auth.getRole() || {}).roleId || (syncData && syncData.roleId) || (user && user.id) || null}
                    onChanged={() => setWeekSaved(getScores(WZ_SCORE_KEY).some(s => String(s.week) === String(wzWeek)))}
                />
                <PpcScoreSection bosses={ppcBosses} currentWeek={ppcWeek} syncStamp={syncStamp} />
            </div>

            <div className="mine-section mine-follows">
                <div className="mine-section-header">
                    <h3>关注列表</h3>
                    {follows.length > 0 && <button className="clear-btn" onClick={clearFollows}>清空</button>}
                </div>
                <div className="follow-list">
                    {follows.length === 0 && <span className="follow-empty">还没有关注任何人，在玩家查询页点「关注」即可收藏到这里</span>}
                    {follows.map(f => (
                        <div className="follow-item" key={f.id}>
                            {f.portrait && <img className="follow-avatar" src={getImageUrl(f.portrait)} alt="" onError={e => { e.currentTarget.style.display = 'none'; }} />}
                            <div className="follow-info">
                                <div className="follow-name">{f.name}</div>
                                <div className="follow-id">ID: {f.id}</div>
                            </div>
                            <button className="follow-remove" onClick={() => removeFollow(f.id)}>取关</button>
                        </div>
                    ))}
                </div>
            </div>

            {loginModal && (
                <LoginModal
                    onClose={() => setLoginModal(null)}
                    userLoggedIn={!!user}
                    kuroBound={kuroBound}
                    onLoggedIn={data => {
                        setLoginModal(null);
                        setGuideMsg(data && data.adopted ? '已恢复你原有的账号，历史分数与关注都还在' : '');
                        setUser(auth.isLoggedIn() ? { id: auth.playerId, name: auth.playerName } : null);
                        setAuthTick(t => t + 1); // 触发库街区恢复绑定/自动同步
                        flushPendingScores().catch(() => {}).finally(() => setSyncStamp(v => v + 1));
                        setKuroBound(!!getKuroToken());
                    }}
                />
            )}
        </div>
    );
}
