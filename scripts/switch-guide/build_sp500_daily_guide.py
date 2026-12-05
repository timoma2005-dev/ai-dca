#!/usr/bin/env python3
"""换基引导「标普500」池的日线溢价历史（标普 ETF 暂无长分钟线，先用日线口径）。

日溢价 = 当日收盘价 / 当日单位净值 - 1（%）；收盘价取腾讯日 K（不复权），净值取天天基金 FundMNHisNetList。
输出与 nasdaq-radar 同形的 {date, computedAt, etfs:[{code,name,premium}], premiumHistory:[{date,premiums}]}，
由 cn-data /api/notify/switch/guide?pool=sp500 读取（teaser.js buildSwitchGuide）。
"""
import json
import os
import sys
import urllib.request
from datetime import datetime, timezone

POOL = [('513500', '博时标普500ETF(QDII)'), ('513650', '南方标普500ETF(QDII)'), ('159612', '国泰标普500ETF(QDII)'), ('159655', '华夏标普500ETF(QDII)')]
DAYS = 260
OUT = os.environ.get('SWITCH_GUIDE_SP500_FILE', '/var/lib/ai-dca-cn-data/switch-guide-sp500.json')
UA = {'User-Agent': 'Mozilla/5.0 ai-dca-cn'}


def get_json(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=15) as res:
        return json.loads(res.read().decode('utf-8'))


def prefixed(code):
    return ('sh' if code.startswith('5') else 'sz') + code


def load_close(code):
    sym = prefixed(code)
    data = get_json(f'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={sym},day,,,{DAYS},')
    rows = (data.get('data') or {}).get(sym, {}).get('day') or []
    return {r[0]: float(r[2]) for r in rows if len(r) > 2 and float(r[2] or 0) > 0}


def load_nav(code):
    data = get_json(f'https://fundmobapi.eastmoney.com/FundMNewApi/FundMNHisNetList?FCODE={code}&pageIndex=1&pagesize={DAYS}&deviceid=ai-dca-cn&plat=Android&product=EFund&version=6.5.5')
    out = {}
    for r in data.get('Datas') or []:
        try:
            nav = float(r.get('DWJZ'))
        except (TypeError, ValueError):
            continue
        if r.get('FSRQ') and nav > 0:
            out[r['FSRQ']] = nav
    return out


def main():
    by_date = {}
    for code, _ in POOL:
        try:
            close, nav = load_close(code), load_nav(code)
        except Exception as error:  # noqa: BLE001
            print(f'{code} fetch failed: {error}', file=sys.stderr)
            continue
        for day, px in close.items():
            if day in nav:
                by_date.setdefault(day, {})[code] = round((px / nav[day] - 1) * 100, 4)
    days = sorted(d for d, v in by_date.items() if len(v) >= 2)
    if len(days) < 5:
        print('not enough days', file=sys.stderr)
        return 1
    last = days[-1]
    out = {
        'pool': 'sp500',
        'basis': 'daily',
        'premiumBasis': 'close / same-day nav - 1',
        'date': last,
        'computedAt': datetime.now(timezone.utc).isoformat(),
        'etfs': [{'code': c, 'name': n, 'premium': by_date[last][c]} for c, n in POOL if c in by_date[last]],
        'premiumHistory': [{'date': d, 'premiums': by_date[d]} for d in days],
    }
    tmp = OUT + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(out, f, ensure_ascii=False)
    os.replace(tmp, OUT)
    print(json.dumps({'date': last, 'days': len(days), 'from': days[0], 'today': by_date[last]}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
