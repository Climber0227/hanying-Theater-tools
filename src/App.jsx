import React, { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import Nav from './components/Nav.jsx';
import WarzonePage from './components/WarzonePage.jsx';
import AdFloat from './components/AdFloat.jsx';
import UpdateRail from './components/UpdateRail.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import { LATEST_RELEASE } from './data/changelog.js';
import './styles/app.css';

// 页面懒加载（首屏只加载排行榜核心）
const PlayerPage = lazy(() => import('./components/PlayerPage.jsx'));
const PpcPage = lazy(() => import('./components/PpcPage.jsx'));
const MinePage = lazy(() => import('./components/MinePage.jsx'));
const ChangelogPage = lazy(() => import('./components/ChangelogPage.jsx'));
const StatsPage = lazy(() => import('./components/StatsPage.jsx'));
const UpdateNoticeModal = lazy(() => import('./components/Modals/UpdateNoticeModal.jsx'));

// 已经看过哪一版「本次更新」：值 = LATEST_RELEASE.id（日期 + 文案哈希）
const RELEASE_SEEN_KEY = 'huaxu_release_seen';

// 切页时 chunk 还在下载（首屏没预取到 / 弱网）：给一个和整体风格一致的占位，别只剩一行灰字
const PAGE_FALLBACK = (
    <div className="page-loader">
        <span className="page-loader-ring" aria-hidden="true" />
        <span className="page-loader-text">正在加载…</span>
    </div>
);

export default function App() {
    // 页面状态持久化：URL hash（刷新/分享保留当前页）
    const [page, setPage] = useState(() => {
        const h = window.location.hash.replace(/^#\/?/, '');
        return ['warzone', 'player', 'ppc', 'mine', 'stats', 'changelog'].includes(h) ? h : 'warzone';
    });
    const [pendingPlayerId, setPendingPlayerId] = useState(null);
    const [notice, setNotice] = useState(null);

    // 每次更新后的第一次进站，弹一次「本次更新」。
    // 版本 id 由更新日志最新一条算出来：新增/改动那条文案 → id 变 → 再弹一次；
    // 只发样式或小修而没写日志时 id 不变，老用户不会被反复打扰。
    useEffect(() => {
        if (!LATEST_RELEASE) return;
        let seen = '';
        try {
            seen = localStorage.getItem(RELEASE_SEEN_KEY) || '';
        } catch { /* 隐私模式拿不到本地存储，就当作没看过 */ }
        if (seen === LATEST_RELEASE.id) return;
        const hash = window.location.hash.replace(/^#\/?/, '');
        if (hash === 'changelog') return;
        const timer = setTimeout(() => setNotice(LATEST_RELEASE), 900);
        return () => clearTimeout(timer);
    }, []);

    // 首屏稳定后，空闲时预取其它页面的代码块：点导航直接出内容，不再等 chunk 下载+解析。
    // 省流量模式 / 2G 下跳过（预取只是抢跑，不应该让用户为流量买单）。
    useEffect(() => {
        const conn = navigator.connection;
        if (conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || ''))) return;
        const idle = window.requestIdleCallback || (cb => setTimeout(cb, 1500));
        const handle = idle(
            () => {
                import('./components/PlayerPage.jsx');
                import('./components/PpcPage.jsx');
                import('./components/MinePage.jsx');
                import('./components/StatsPage.jsx');
                import('./components/ChangelogPage.jsx');
            },
            { timeout: 4000 }
        );
        return () => {
            if (window.cancelIdleCallback) window.cancelIdleCallback(handle);
            else clearTimeout(handle);
        };
    }, []);

    const changePage = useCallback(next => {
        setPage(next);
        try {
            if (next === 'warzone') {
                if (window.location.hash) history.replaceState(null, '', window.location.pathname + window.location.search);
            } else {
                history.replaceState(null, '', `#/${next}`);
            }
        } catch { /* 忽略 */ }
    }, []);

    // 从任意页面打开玩家查询
    const openPlayer = useCallback(id => {
        setPendingPlayerId(String(id));
        changePage('player');
    }, [changePage]);

    // 关掉「本次更新」：记下这一版的 id，之后同一版不再弹
    const dismissNotice = useCallback(openLog => {
        setNotice(null);
        try {
            if (LATEST_RELEASE) localStorage.setItem(RELEASE_SEEN_KEY, LATEST_RELEASE.id);
        } catch { /* 忽略 */ }
        if (openLog) changePage('changelog');
    }, [changePage]);

    return (
        <ErrorBoundary>
            <div className="container">
                <Nav current={page} onChange={changePage} />
                <div className="page-fade" key={page}>
                    {page === 'warzone' && <WarzonePage onOpenPlayer={openPlayer} />}
                    <Suspense fallback={PAGE_FALLBACK}>
                        {page === 'player' && <PlayerPage pendingPlayerId={pendingPlayerId} />}
                        {page === 'ppc' && <PpcPage onOpenPlayer={openPlayer} />}
                        {page === 'mine' && <MinePage />}
                        {page === 'stats' && <StatsPage />}
                        {page === 'changelog' && <ChangelogPage />}
                    </Suspense>
                </div>
                {page === 'warzone' && <UpdateRail onChangePage={changePage} />}
                {notice && (
                    <Suspense fallback={null}>
                        <UpdateNoticeModal
                            release={notice}
                            onClose={() => dismissNotice(false)}
                            onOpenLog={() => dismissNotice(true)}
                        />
                    </Suspense>
                )}
                <AdFloat />
                <a
                    className="corner-feedback"
                    href="https://wpa.qq.com/msgrd?v=3&uin=2813509189&site=qq&menu=yes"
                    target="_blank"
                    rel="noreferrer"
                >
                    反馈bug联系作者QQ：2813509189
                </a>
            </div>
        </ErrorBoundary>
    );
}
