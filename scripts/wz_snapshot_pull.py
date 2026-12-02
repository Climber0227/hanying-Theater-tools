#!/usr/bin/env python3
"""每天 18:30（Asia/Shanghai）把有登录态玩家的库街区战区分数拉一次，写进 wz_player_weeks。

为什么是 18:30：
  战区周日 18:00 结算（= 10:00Z），周一 05:00 开新周（= 前一周日 21:00Z）。
  18:30 这一次既能拿到「当天最新分」，周日那一次又正好落在结算之后，
  服务端按 week_finish < now 自动锁定该周，得到的就是最终结算分。

链路：
  1. GET  {SITE}/api/wz-scores?action=targets   （x-cron-secret）→ 拿到 token + 游戏 uid
  2. 逐个调库街区：refreshData（让服务器去游戏拉最新）→ area（各区分数 + 阵容）
  3. POST {SITE}/api/wz-scores?action=ingest    （x-cron-secret）→ upsert 快照

环境变量：
  SITE         站点地址，默认 https://jiatenghui.icu
  CRON_SECRET  与 Vercel 上的同名环境变量一致（GitHub Actions 用 secrets.CRON_SECRET）
  LIMIT        单次最多处理多少个玩家，默认 200
  THROTTLE     每个玩家之间的间隔秒数，默认 0.8
"""
import json
import os
import random
import string
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

SITE = os.environ.get('SITE', 'https://jiatenghui.icu').rstrip('/')
CRON_SECRET = os.environ.get('CRON_SECRET', '').strip()
LIMIT = int(os.environ.get('LIMIT', '200'))
THROTTLE = float(os.environ.get('THROTTLE', '0.8'))

KURO_BASE = 'https://api.kurobbs.com'
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')

# 周号基准：第 599 周 = 2026-11-29T21:00Z（周一 05:00 CST）开 → 2026-12-06T10:00Z（周日 18:00 CST）关
# 注意开榜到关榜不是整 7 天：周一 05:00 开、周日 18:00 关，所以开始/结束各自用独立基准推进
BASE_WEEK = 599
BASE_START = datetime(2026, 11, 29, 21, 0, tzinfo=timezone.utc)
BASE_FINISH = datetime(2026, 12, 6, 10, 0, tzinfo=timezone.utc)
WEEK = timedelta(days=7)


def week_window(week):
    delta = WEEK * (week - BASE_WEEK)
    return BASE_START + delta, BASE_FINISH + delta


def week_of_now(now=None):
    now = now or datetime.now(timezone.utc)
    return BASE_WEEK + int((now - BASE_START).total_seconds() // (7 * 86400))


def rand_devcode():
    return ''.join(random.choice(string.ascii_uppercase + string.digits) for _ in range(32))


def http(url, data=None, headers=None, timeout=20):
    body = None
    h = {'User-Agent': UA, 'Accept': 'application/json, text/plain, */*'}
    if headers:
        h.update(headers)
    if data is not None:
        body = json.dumps(data).encode('utf-8')
        h.setdefault('Content-Type', 'application/json')
    req = urllib.request.Request(url, data=body, headers=h, method='POST' if body else 'GET')
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode('utf-8', 'replace'))


def kuro_post(path, token, fields, timeout=20):
    body = '&'.join(
        '%s=%s' % (urllib.parse.quote(str(k)), urllib.parse.quote(str(v)))
        for k, v in fields.items() if v is not None
    ).encode('utf-8')
    h = {
        'User-Agent': UA,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'source': 'h5',
        'devcode': rand_devcode(),
        'token': token,
        'Accept': 'application/json, text/plain, */*',
    }
    req = urllib.request.Request(KURO_BASE + path, data=body, headers=h, method='POST')
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode('utf-8', 'replace'))


def kuro_game(path, token, uid, server_id, timeout=25):
    res = kuro_post(path, token, {'serverId': server_id, 'roleId': uid}, timeout)
    if not isinstance(res, dict) or res.get('code') not in (0, 200):
        raise RuntimeError('kuro %s: %s' % (path, (res or {}).get('msg') or (res or {}).get('message')))
    return res.get('data') or {}


def build_zones(area):
    zones = []
    stage_list = ((area or {}).get('areaInfo') or {}).get('stageFightInfoList') or []
    for stage in stage_list:
        name = stage.get('stageName')
        if not name:
            continue
        team = []
        subs = []
        for bf in stage.get('areaBuffFightInfoList') or []:
            if not bf.get('buffName'):
                continue
            subs.append({'name': bf.get('buffName'), 'score': bf.get('point') or 0})
            for item in bf.get('bodyList') or []:
                info = item.get('bodyInfo') or {}
                body = info.get('body') or {}
                if body.get('bodyName'):
                    team.append({
                        'name': body.get('bodyName'),
                        'grade': info.get('grade') or '',
                        'id': body.get('bodyId') or '',
                    })
        zones.append({
            'name': name,
            'score': stage.get('point') or 0,
            'team': team,
            'subZones': [s['name'] for s in subs],
            'times': stage.get('totalNum') or 0,
        })
    return zones


def fetch_targets():
    players, offset = [], 0
    while True:
        url = '%s/api/wz-scores?action=targets&limit=200&offset=%d' % (SITE, offset)
        res = http(url, headers={'x-cron-secret': CRON_SECRET}, timeout=30)
        data = (res or {}).get('data') or {}
        batch = data.get('players') or []
        players.extend(batch)
        offset += len(batch)
        if not batch or offset >= int(data.get('total') or 0):
            break
    return players


def post_snapshot(uid, week, difficulty, role_name, total, zones, start, finish):
    payload = {
        'uid': uid,
        'week': week,
        'difficulty': difficulty,
        'roleName': role_name,
        'total': total,
        'zones': zones,
        'start': start.isoformat().replace('+00:00', 'Z'),
        'finish': finish.isoformat().replace('+00:00', 'Z'),
    }
    return http('%s/api/wz-scores?action=ingest' % SITE, data=payload,
                headers={'x-cron-secret': CRON_SECRET}, timeout=30)


def main():
    if not CRON_SECRET:
        print('[fatal] 缺少 CRON_SECRET')
        return 1
    now = datetime.now(timezone.utc)
    week = week_of_now(now)
    start, finish = week_window(week)
    print('[week] %d  %s → %s  (now %s)' % (week, start.isoformat(), finish.isoformat(), now.isoformat()))

    players = fetch_targets()
    players = players[:LIMIT]
    print('[targets] %d 个玩家（本次最多 %d）' % (len(players), LIMIT))

    ok = skip = fail = locked = 0
    for i, p in enumerate(players, 1):
        uid, token, server_id = p['uid'], p['token'], p.get('serverId') or '1000'
        try:
            try:
                kuro_game('/haru/roleBox/refreshData', token, uid, server_id)
            except Exception as e:  # 刷新失败就用缓存数据继续
                print('  [warn] %s refreshData: %s' % (uid, e))
            area = kuro_game('/haru/roleBox/area', token, uid, server_id)
            zones = build_zones(area)
            if not zones:
                skip += 1
                print('  [skip] %s 没有战区数据（本周未参与？）' % uid)
                continue
            total = sum(z['score'] for z in zones)
            difficulty = 16
            res = post_snapshot(uid, week, difficulty, p.get('roleName') or '',
                                total, zones, start, finish)
            data = (res or {}).get('data') or {}
            if data.get('locked'):
                locked += 1
            ok += 1
            print('  [ok] %s %s 总分 %d 区 %d 个%s' % (
                uid, p.get('roleName') or '', total, len(zones),
                '（已锁定）' if data.get('locked') else ''))
        except Exception as e:
            fail += 1
            msg = str(e)
            print('  [fail] %s %s' % (uid, msg[:160]))
            if 'token' in msg.lower() or '登录' in msg:
                print('         ↑ 可能需要重新绑定库街区')
        if i < len(players):
            time.sleep(THROTTLE + random.random() * 0.4)

    print('[done] ok=%d locked=%d skip=%d fail=%d' % (ok, locked, skip, fail))
    return 0 if fail == 0 else 2


if __name__ == '__main__':
    sys.exit(main())
