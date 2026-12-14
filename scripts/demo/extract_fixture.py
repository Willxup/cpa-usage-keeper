#!/usr/bin/env python3
"""从只读 SQLite 提取数值样本；所有标识在内存中映射为虚构值。"""
import argparse
import datetime as dt
import json
import math
import sqlite3
from pathlib import Path

# 仅查询统计数值和用于建立关联的标识；绝不输出后者，也不读取请求正文、路径或凭据。
COLUMNS = (
    'timestamp', 'model', 'auth_index', 'api_group_key', 'failed',
    'latency_ms', 'ttft_ms', 'input_tokens', 'output_tokens', 'reasoning_tokens',
    'cache_read_tokens', 'cache_creation_tokens', 'total_tokens', 'cost_usd', 'cost_available',
)
MODELS = (
    'gpt-4o', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o-mini', 'o3', 'o4-mini',
    'claude-sonnet-4-5', 'claude-opus-4-5', 'claude-haiku-4-5',
    'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3-pro-preview',
)


def number(value, ceiling):
    try:
        result = float(value or 0)
        return max(0, min(result, ceiling)) if math.isfinite(result) else 0
    except (TypeError, ValueError):
        return 0


def timestamp(value):
    parsed = dt.datetime.fromisoformat(str(value).replace('Z', '+00:00'))
    return (parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)).astimezone(dt.timezone.utc)


def extract(database, stride=50, days=65):
    # mode=ro 禁止修改源库；表名和列是固定代码，不接受外部 SQL。
    # immutable 避免创建 WAL/SHM，要求输入为已检查点的静态快照。
    uri = Path(database).resolve().as_uri() + '?mode=ro&immutable=1'
    with sqlite3.connect(uri, uri=True) as db:
        db.row_factory = sqlite3.Row
        rows = db.execute('SELECT ' + ', '.join(COLUMNS) + ' FROM usage_events ORDER BY timestamp DESC, id DESC')
        maps = {'model': {}, 'auth_index': {}, 'api_group_key': {}}
        result = []
        anchor = None
        for index, row in enumerate(rows):
            try:
                when = timestamp(row['timestamp'])
            except (TypeError, ValueError):
                continue
            if anchor is None:
                anchor = when
            age = max(0, int((anchor - when).total_seconds()))
            if age > days * 86400:
                break
            # 保留最近一小时的真实密度，历史均匀抽样；另保留少量失败样本。
            if age > 3600 and index % stride and not (row['failed'] and index % 10 == 0):
                continue
            def mapped(field, prefix):
                values = maps[field]
                key = str(row[field] or '')
                if key not in values:
                    values[key] = len(values) + 1
                return f'{prefix}-{values[key]}'
            model_index = int(mapped('model', 'model').split('-')[1]) - 1
            model = MODELS[model_index] if model_index < len(MODELS) else f'demo-model-{model_index + 1}'
            identity = mapped('auth_index', 'credential')
            key = mapped('api_group_key', 'key')
            result.append({
                'age_seconds': age, 'model': model, 'identity': identity, 'key': key,
                # 仅按替代身份编号生成类型，保证同一身份始终属于同一分区。
                'auth_type': 2 if int(identity.split('-')[1]) % 3 == 0 else 1, 'failed': bool(row['failed']),
                'latency_ms': int(number(row['latency_ms'], 600000)),
                'ttft_ms': int(number(row['ttft_ms'], 600000)),
                'input_tokens': int(number(row['input_tokens'], 10000000)),
                'output_tokens': int(number(row['output_tokens'], 10000000)),
                'reasoning_tokens': int(number(row['reasoning_tokens'], 10000000)),
                'cache_read_tokens': int(number(row['cache_read_tokens'], 10000000)),
                'cache_creation_tokens': int(number(row['cache_creation_tokens'], 10000000)),
                'total_tokens': int(number(row['total_tokens'], 10000000)),
                'cost_usd': round(number(row['cost_usd'], 1000), 8),
                'cost_available': bool(row['cost_available']),
            })
        # 超大数据库也必须生成有界文件；均匀保留首尾，避免只剩最新时段。
        if len(result) > 8000:
            result = [result[i * (len(result) - 1) // 7999] for i in range(8000)]
        return {'version': 1, 'events': result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('database', help='只读的源 SQLite 数据库')
    parser.add_argument('output', help='脱敏 JSON 输出路径')
    parser.add_argument('--stride', type=int, default=50)
    parser.add_argument('--days', type=int, default=65)
    args = parser.parse_args()
    if args.stride < 1 or args.days < 1:
        parser.error('stride and days must be positive')
    data = extract(args.database, args.stride, args.days)
    Path(args.output).write_text(json.dumps(data, ensure_ascii=True, separators=(',', ':')) + '\n', encoding='utf-8')
    print(f"Extracted {len(data['events'])} sanitized events")


if __name__ == '__main__':
    main()
