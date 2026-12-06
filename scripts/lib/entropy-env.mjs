/**
 * 熵钟异数子区归属。
 *
 * 背景：`zones[熵钟异数].buffs` 给出本周两个环境（各带一条 buff，description 里写明加成元素），
 * 榜单每条记录用 `environment: 0|1` 指向其中一个。多数周 0/1 就是 buffs 的下标，
 * 但存在例外（例如第 492 周：buffs=[暗影深林(暗), 蚀刃峰岭(物理)]，而 100 条记录全 environment=0，
 * 队伍却清一色物理——说明这一周的下标顺序与 buffs 数组顺序相反）。
 *
 * 这里用「队伍元素应匹配所在环境的 buff 元素」这条硬约束投票：两个下标各自看前 8 名的角色元素，
 * 若匹配到「另一个」buff 的元素更多，就判定本周需要互换。没有足够证据时保持原下标。
 */

const ELEMENT_RULES = [
    ['暗', /暗属性|黯衍/],
    ['物理', /物理|真意斩/],
    ['火', /火属性/],
    ['雷', /雷属性/],
    ['冰', /冰属性/],
    ['空', /空属性/],
];

export function elementOf(text) {
    const s = String(text || '');
    for (const [name, re] of ELEMENT_RULES) if (re.test(s)) return name;
    return '';
}

/** 用「基础区 buff 的元素」给角色打标签：角色常出现在哪个元素区，就认为它是该元素。 */
export function buildCharElementMap(zones, rankings) {
    const zoneEl = new Map();
    for (const z of zones || []) {
        if (z.name === '熵钟异数') continue;
        const el = elementOf(z.buffs?.[0]?.description);
        if (el) zoneEl.set(z.id, el);
    }
    const votes = new Map();
    for (const row of rankings || []) {
        for (const entry of row.zones || []) {
            const el = zoneEl.get(entry.id);
            if (!el || !(entry.score > 0)) continue;
            for (const c of (entry.characters || []).slice(0, 3)) {
                const key = `${c.characterName}·${c.frameName}`;
                if (!votes.has(key)) votes.set(key, {});
                const m = votes.get(key);
                m[el] = (m[el] || 0) + 1;
            }
        }
    }
    const map = new Map();
    for (const [key, m] of votes) {
        const total = Object.values(m).reduce((a, b) => a + b, 0);
        const [el, n] = Object.entries(m).sort((a, b) => b[1] - a[1])[0];
        if (total >= 2 && n / total >= 0.6) map.set(key, el);
    }
    return map;
}

function dominantElement(entries, charEl) {
    const top = entries.slice().sort((a, b) => b.score - a.score).slice(0, 8);
    const cnt = {};
    for (const e of top) {
        for (const c of (e.characters || []).slice(0, 3)) {
            const el = charEl.get(`${c.characterName}·${c.frameName}`);
            if (el) cnt[el] = (cnt[el] || 0) + 1;
        }
    }
    const best = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0];
    return best ? best[0] : '';
}

/** 本周熵钟异数的 environment 下标是否需要互换。 */
export function entropyEnvFlip(entropyZone, rankings, charEl) {
    const buffs = entropyZone?.buffs || [];
    if (!entropyZone || buffs.length < 2) return false;
    const els = buffs.map(b => elementOf(b.description));
    if (!els[0] || !els[1] || els[0] === els[1]) return false;

    const per = [[], []];
    for (const row of rankings || []) {
        const entry = (row.zones || []).find(x => x.id === entropyZone.id);
        if (!entry || !(entry.score > 0)) continue;
        per[entry.environment === 1 ? 1 : 0].push(entry);
    }

    let pos = 0;
    let rev = 0;
    per.forEach((list, i) => {
        const el = dominantElement(list, charEl);
        if (!el) return;
        if (el === els[i]) pos++;
        else if (el === els[1 - i]) rev++;
    });
    return rev > pos;
}

/** 把一条记录的 environment 换算成具体的环境名。 */
export function envNameOf(entry, entropyZone, buffNames, flip) {
    const idx = entry.environment === 1 ? 1 : 0;
    const name = buffNames[flip ? 1 - idx : idx];
    return name || entropyZone?.name || '';
}
