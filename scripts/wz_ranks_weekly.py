# 战区榜单镜像库 · 每周增量抓取（GitHub Actions 调用）
# 源站 api.huaxu.app 在 Cloudflare 后面，对数据中心 IP 返回 403 挑战页，
# 所以用 curl_cffi 模拟 Chrome TLS 指纹；抓到的榜单入库后，站内用户查历史只读我们自己的库，
# 源站一周只会被拉这一轮（16 个段位 = 传奇…预备）。
import json
import os
import sys
import time
from datetime import datetime, timezone

from curl_cffi import requests as cffi

BASE = 'https://api.huaxu.app/servers/cn/warzone'
UPLOAD = os.environ.get('HUAXU_API_BASE', 'https://jiatenghui.icu') + '/api/wz-ranks?action=ingest'
TOKEN = os.environ.get('WZ_INGEST_TOKEN', 'huaxu-wz-mirror-2026')
DIFFS = [str(i) for i in range(1, 17)]
START_WEEK = 488


def get_json(url, timeout=60, retries=3):
    last = None
    for attempt in range(retries):
        try:
            r = cffi.get(url, impersonate='chrome', timeout=timeout)
            if r.status_code != 200:
                raise RuntimeError(f'http {r.status_code}')
            return r.json()
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(0.8 * (attempt + 1))
    raise RuntimeError(f'{url} 拉取失败: {last}')


def trim(payload):
    data = payload.get('data') or {}
    wz = data.get('warzone') or {}
    area = [
        {
            'id': z.get('id'),
            'name': z.get('name') or '',
            'description': z.get('description') or '',
            'buffs': [b.get('name') for b in (z.get('buffs') or []) if b.get('name')],
        }
        for z in ((wz.get('area') or {}).get('zones') or [])
    ]
    rows = []
    for r in (data.get('rankings') or []):
        player = r.get('player') or {}
        pid = str(player.get('id') or '')
        if not pid.isdigit():
            continue
        rows.append({
            'playerId': pid,
            'name': player.get('name') or '',
            'total': r.get('score') or 0,
            'rank': r.get('rank') or 0,
            'zones': [
                {
                    'id': z.get('id'),
                    'score': z.get('score') or 0,
                    'characters': [
                        {
                            'id': c.get('id'),
                            'characterName': c.get('characterName') or '',
                            'frameName': c.get('frameName') or '',
                            'rank': c.get('rank') or 0,
                        }
                        for c in (z.get('characters') or [])
                    ],
                }
                for z in (r.get('zones') or [])
            ],
        })
    return {
        'week': wz.get('activity'),
        'difficulty': int(wz.get('challenge') or 0),
        'start': wz.get('start'),
        'finish': wz.get('end'),
        'area': area,
        'rows': rows,
    }


def ingest(task, retries=3):
    body = json.dumps(task).encode()
    last = None
    for attempt in range(retries):
        try:
            r = cffi.post(UPLOAD, data=body, headers={
                'Content-Type': 'application/json',
                'x-wz-token': TOKEN,
            }, impersonate='chrome', timeout=120)
            if r.status_code != 200:
                raise RuntimeError(f'ingest {r.status_code}: {r.text[:200]}')
            return r.json()
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(1.0 * (attempt + 1))
    raise RuntimeError(f'入库失败: {last}')


def coverage():
    url = os.environ.get('HUAXU_API_BASE', 'https://jiatenghui.icu') + '/api/wz-ranks?coverage=1'
    r = cffi.get(url, impersonate='chrome', timeout=60)
    if r.status_code != 200:
        raise RuntimeError(f'coverage {r.status_code}')
    done = set()
    for w in (r.json().get('data') or {}).get('coverage') or []:
        for d in (w.get('difficulties') or []):
            done.add(f'{w["week"]}:{d}')
    return done


def main():
    argv = sys.argv[1:]
    only_week = None
    if '--week' in argv:
        only_week = int(argv[argv.index('--week') + 1])
    from_week = int(argv[argv.index('--from') + 1]) if '--from' in argv else START_WEEK

    if only_week:
        weeks = [only_week]
    else:
        current = int(get_json(f'{BASE}/current/16')['data']['warzone']['activity'])
        target = current - 1  # 最新周的数据由库街区同步提供，镜像只到最后一周
        weeks = list(range(from_week, target + 1))
        print(f'[wz-ranks] 源站当前周 {current}，本轮入库 {weeks[0]}..{weeks[-1]}')

    try:
        done = coverage()
        print(f'[wz-ranks] 库里已有 {len(done)} 个周/段位组合')
    except Exception as e:  # noqa: BLE001
        print(f'[wz-ranks] 读覆盖率失败，按全量处理：{e}')
        done = set()

    ok = empty = fail = 0
    for week in weeks:
        for diff in DIFFS:
            if f'{week}:{diff}' in done:
                continue
            label = f'w{week}/d{diff}'
            try:
                task = trim(get_json(f'{BASE}/{week}/{diff}'))
                if not task['rows']:
                    empty += 1
                    continue
                ingest({**task, 'week': week, 'difficulty': int(diff)})
                ok += 1
                if ok % 10 == 0:
                    print(f'[{label}] ok 累计 {ok}')
            except Exception as e:  # noqa: BLE001
                fail += 1
                print(f'[{label}] 失败：{e}')
    print(f'[wz-ranks] 完成：成功 {ok}，空榜 {empty}，失败 {fail} @ {datetime.now(timezone.utc).isoformat()}')


if __name__ == '__main__':
    main()
