#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
每日战区快照拉取（GitHub Actions 入口）

服务端（api/wz-cron.js）自己从 user_data 取 kuro_token 去调库街区接口并把分数
写进 wz_player_weeks —— token 不出服务端。本脚本只负责按批触发：

    POST {SITE}/api/wz-cron?action=sync   {limit, offset}  header x-wz-token
    直到 next >= total

为什么不在 Actions 里直接调库街区：那需要把每个用户的 token 发给 Actions，
一旦日志/缓存泄漏就等于泄漏所有人的库街区登录态。

定时：每天 10:30 UTC（= 18:30 北京时间）。战区周日 18:00 关榜，所以周日那次
拉到的就是该周最终分（服务端按 week_finish < now 自动置 locked=true）。
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request

SITE = os.environ.get('SITE', 'https://jiatenghui.icu').rstrip('/')
WZ_TOKEN = os.environ.get('WZ_INGEST_TOKEN', 'huaxu-wz-mirror-2026')
LIMIT = int(os.environ.get('LIMIT', '3'))     # 单次批大小（服务端上限 5）
MAX_ROUNDS = int(os.environ.get('MAX_ROUNDS', '400'))


def call(action, body=None, timeout=60):
    url = '%s/api/wz-cron?action=%s' % (SITE, action)
    data = None
    if body is not None:
        data = json.dumps(body).encode('utf-8')
    req = urllib.request.Request(url, data=data, method='POST' if data is not None else 'GET')
    req.add_header('content-type', 'application/json')
    req.add_header('x-wz-token', WZ_TOKEN)
    req.add_header('user-agent', 'huaxu-wz-snapshot/1.0')
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode('utf-8', 'replace'))
    except urllib.error.HTTPError as e:
        payload = ''
        try:
            payload = e.read().decode('utf-8', 'replace')[:300]
        except Exception:
            pass
        raise RuntimeError('HTTP %s %s %s' % (e.code, url, payload))


def main():
    print('[site] %s  limit=%d  token=%d字符' % (SITE, LIMIT, len(WZ_TOKEN)))
    offset = 0
    totals = {'ok': 0, 'locked': 0, 'skip': 0, 'fail': 0}
    total_players = None
    rounds = 0

    while rounds < MAX_ROUNDS:
        rounds += 1
        res = call('sync', {'limit': LIMIT, 'offset': offset})
        data = (res or {}).get('data') or {}
        total_players = data.get('total', total_players)
        print('[batch %d] total=%s offset=%s next=%s ok=%s locked=%s skip=%s fail=%s' % (
            rounds, data.get('total'), data.get('offset'), data.get('next'),
            data.get('ok'), data.get('locked'), data.get('skip'), data.get('fail')))

        for item in (data.get('results') or []):
            state = item.get('state')
            if state in totals:
                totals[state] += 1
            if state == 'fail':
                print('  [fail] %s %s' % (item.get('uid'), item.get('reason')))
            elif state == 'skip':
                print('  [skip] %s %s' % (item.get('uid'), item.get('reason')))
            elif state == 'locked':
                print('  [locked] %s 总分 %s（该周已锁定）' % (item.get('uid'), item.get('total')))
            else:
                print('  [ok] %s 总分 %s 区 %s 个' % (item.get('uid'), item.get('total'), item.get('zones')))

        nxt = data.get('next')
        if nxt is None or nxt <= offset:
            break
        offset = nxt
        if total_players is not None and offset >= total_players:
            break
        time.sleep(1.0)

    print('[done] players=%s rounds=%d ok=%d locked=%d skip=%d fail=%d' % (
        total_players, rounds, totals['ok'], totals['locked'], totals['skip'], totals['fail']))
    # 单个人失败（token 过期等）不算整轮失败，日志里可见即可
    return 0


if __name__ == '__main__':
    sys.exit(main())
