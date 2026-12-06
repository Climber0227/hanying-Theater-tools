#!/usr/bin/env python3
"""把官方每周环境（纷争战区传奇档 area）的原始响应抓到本地目录。

源站 api.huaxu.app 在 Cloudflare 后面对数据中心 IP 返回 403 挑战页，
用 curl_cffi 模拟 Chrome TLS 指纹绕过（GitHub Actions 里就是这么跑的）。

用法：
  python scripts/wz_env_fetch.py --from 598 --to 601 --out tmp/wz-env-raw
  （--to 留空时用 current 接口返回的周号）
"""
import argparse
import json
import os
import sys
import time

from curl_cffi import requests as cffi

BASE = 'https://api.huaxu.app/servers/cn/warzone'
HEADERS = {'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'}


def fetch(path, tries=4):
    last = None
    for i in range(tries):
        try:
            r = cffi.get(f'{BASE}/{path}', impersonate='chrome', headers=HEADERS, timeout=30)
            if r.status_code != 200:
                raise RuntimeError(f'HTTP {r.status_code}')
            return r.json()
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(1.2 * (i + 1))
    raise RuntimeError(f'{path} 抓取失败：{last}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--from', dest='frm', type=int, default=0)
    ap.add_argument('--to', dest='to', type=int, default=0)
    ap.add_argument('--out', default='tmp/wz-env-raw')
    args = ap.parse_args()

    os.makedirs(args.out, exist_ok=True)

    cur = fetch('current/16')
    cur_week = cur.get('data', {}).get('warzone', {}).get('activity')
    with open(os.path.join(args.out, 'current.json'), 'w', encoding='utf-8') as f:
        json.dump(cur, f, ensure_ascii=False)
    print(f'current week = {cur_week}')

    to = args.to or int(cur_week or 0)
    frm = args.frm or to
    if to <= 0:
        raise SystemExit('拿不到目标周号')

    for w in range(frm, to + 1):
        dest = os.path.join(args.out, f'{w}.json')
        if os.path.exists(dest) and os.path.getsize(dest) > 100:
            print(f'w{w} 已存在，跳过')
            continue
        data = fetch(f'{w}/16')
        with open(dest, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False)
        zones = (data.get('data', {}).get('warzone', {}) or {}).get('area', {}).get('zones', [])
        print(f'w{w}: {len(zones)} zones')


if __name__ == '__main__':
    try:
        main()
    except Exception as e:  # noqa: BLE001
        print(f'ERROR: {e}', file=sys.stderr)
        sys.exit(1)
