import React from 'react';
import Modal from './Modal.jsx';

// 每次更新后第一次进站时弹一次「本次更新」。
// 是否已看过由 App.jsx 记在 localStorage（key 里带版本 id），这里只负责展示。

// 2026-12-07 → 2026.12.07
function fmtDate(d) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || ''));
    return m ? `${m[1]}.${m[2]}.${m[3]}` : String(d || '');
}

export default function UpdateNoticeModal({ release, onClose, onOpenLog }) {
    if (!release) return null;
    const items = release.items || [];
    return (
        <Modal
            title="本次更新"
            sub={fmtDate(release.date)}
            onClose={onClose}
        >
            <ul className="update-notice-list">
                {items.map((text, i) => (
                    <li className="update-notice-item" key={i}>
                        <span className="update-notice-dot" aria-hidden="true" />
                        <span className="update-notice-text">{text}</span>
                    </li>
                ))}
            </ul>
            <div className="update-notice-actions">
                <button type="button" className="update-notice-link" onClick={onOpenLog}>
                    查看完整更新日志
                </button>
                <button type="button" className="update-notice-ok" onClick={onClose}>
                    知道了
                </button>
            </div>
            <p className="update-notice-hint">这个提示每次更新只会出现一次</p>
        </Modal>
    );
}
