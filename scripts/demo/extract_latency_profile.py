#!/usr/bin/env python3
"""从只读 SQLite 的数值聚合生成 Demo 联合耗时 profile。"""
import argparse
import bisect
import json
import sqlite3
from pathlib import Path

# 三个数值维度分桶，再对至少 20 条记录聚合；不查询时间、模型、身份或正文。
TTFT_BOUNDS = (500, 1000, 2000, 4000, 8000, 10000, 12000, 14000, 16000, 20000, 24000, 32000, 48000, 64000)
GAP_BOUNDS = (500, 1000, 2000, 4000, 8000, 12000, 16000, 24000, 32000, 48000, 64000)
SPEED_BOUNDS = (20, 40, 60, 100, 200, 500)
MIN_GROUP = 20


def rounded_mean(total, count, unit):
    return max(unit, (total + count * unit // 2) // (count * unit) * unit)


def extract(database):
    # 输入必须是已检查点的静态库；immutable 避免创建源库侧 WAL/SHM。
    uri = Path(database).resolve().as_uri() + '?mode=ro&immutable=1'
    groups = {}
    with sqlite3.connect(uri, uri=True) as db:
        rows = db.execute('SELECT ttft_ms, latency_ms, output_tokens FROM usage_events WHERE failed = 0')
        for ttft, latency, output in rows:
            if not all(isinstance(value, int) for value in (ttft, latency, output)):
                continue
            if ttft <= 0 or latency <= ttft or output <= 0:
                continue
            # 极端值截断后参与同一分桶，不把单次请求的精确数值带到产物中。
            ttft, gap, output = min(ttft, 120000), min(latency - ttft, 180000), min(output, 6000)
            key = (bisect.bisect_right(TTFT_BOUNDS, ttft), bisect.bisect_right(GAP_BOUNDS, gap),
                   bisect.bisect_right(SPEED_BOUNDS, 1000 * output / gap))
            count, total_ttft, total_gap, total_output = groups.get(key, (0, 0, 0, 0))
            groups[key] = (count + 1, total_ttft + ttft, total_gap + gap, total_output + output)
    cells = [[count, rounded_mean(ttft, count, 50), rounded_mean(gap, count, 50), rounded_mean(output, count, 10)]
             for _, (count, ttft, gap, output) in sorted(groups.items()) if count >= MIN_GROUP]
    return {'version': 1, 'min_group_size': MIN_GROUP, 'cells': cells}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('database', help='只读的已检查点 SQLite 静态库')
    parser.add_argument('output', help='聚合 JSON 输出路径')
    args = parser.parse_args()
    if Path(args.database).resolve() == Path(args.output).resolve():
        parser.error('output must not be the source database')
    profile = extract(args.database)
    if not profile['cells']:
        parser.error('not enough valid samples for an aggregated profile')
    Path(args.output).write_text(json.dumps(profile, separators=(',', ':')) + '\n', encoding='utf-8')
    print(f"Generated {len(profile['cells'])} aggregated cells")


if __name__ == '__main__':
    main()
