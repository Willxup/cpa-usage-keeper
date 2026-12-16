#!/usr/bin/env python3
"""检查 fixture 的白名单和构建产物中的常见敏感格式；不是秘密扫描的完整证明。"""
import argparse
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = ROOT / 'web/src/demo/fixture.json'
PROFILE = ROOT / 'web/src/demo/latency-profile.json'
FIELDS = {'age_seconds', 'model', 'identity', 'key', 'auth_type', 'failed', 'latency_ms', 'ttft_ms', 'input_tokens', 'output_tokens', 'reasoning_tokens', 'cache_read_tokens', 'cache_creation_tokens', 'total_tokens', 'cost_usd', 'cost_available'}
PATTERNS = {
    'private key': re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----'),
    'API key format': re.compile(rb'\bsk-[A-Za-z0-9_-]{20,}\b'),
    'JWT format': re.compile(rb'\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\b'),
}


def check_fixture():
    data = json.loads(FIXTURE.read_text(encoding='utf-8'))
    assert set(data) == {'version', 'events'} and data['version'] == 1 and 0 < len(data['events']) <= 8000
    allowed_models = {'gpt-4o', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o-mini', 'o3', 'o4-mini', 'claude-sonnet-4-5', 'claude-opus-4-5', 'claude-haiku-4-5', 'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3-pro-preview'}
    for event in data['events']:
        assert set(event) == FIELDS
        assert event['model'] in allowed_models or re.fullmatch(r'demo-model-[1-9][0-9]*', event['model'])
        assert re.fullmatch(r'credential-[1-9][0-9]*', event['identity'])
        assert re.fullmatch(r'key-[1-9][0-9]*', event['key'])
        assert event['auth_type'] in (1, 2) and isinstance(event['failed'], bool) and isinstance(event['cost_available'], bool)
        for field in FIELDS - {'model', 'identity', 'key', 'failed', 'cost_available'}:
            assert isinstance(event[field], (int, float)) and 0 <= event[field] <= 100000000
    print(f"Fixture whitelist OK: {len(data['events'])} records")


def check_latency_profile():
    data = json.loads(PROFILE.read_text(encoding='utf-8'))
    assert set(data) == {'version', 'min_group_size', 'cells'} and data['version'] == 1 and data['min_group_size'] >= 20
    assert 0 < len(data['cells']) <= 1000
    for cell in data['cells']:
        assert isinstance(cell, list) and len(cell) == 4 and all(type(value) is int for value in cell)
        count, ttft, gap, output = cell
        assert count >= data['min_group_size'] and 0 < ttft <= 120000 and 0 < gap <= 180000 and 0 < output <= 6000
        assert ttft % 50 == 0 and gap % 50 == 0 and output % 10 == 0
    print(f"Latency profile whitelist OK: {len(data['cells'])} aggregated cells")


def check_routes(directory):
    usage = (ROOT / 'web/src/lib/usageNavigation.ts').read_text(encoding='utf-8').split('const USAGE_TAB_PATHS:', 1)[1].split('};', 1)[0]
    viewer = (ROOT / 'web/src/features/key-viewer/navigation.ts').read_text(encoding='utf-8').split('export const KEY_VIEWER_PAGE_PATHS:', 1)[1].split('};', 1)[0]
    routes = set(re.findall(r":\s*'(/[-a-z]+)'", usage + viewer))
    if not routes:
        raise SystemExit('Could not enumerate application routes')
    root = Path(directory)
    for route in [''] + sorted(routes):
        page = root / route.lstrip('/') / 'index.html'
        if not page.is_file():
            raise SystemExit(f'Missing static route: {route or "/"}')
        html = page.read_text(encoding='utf-8')
        if '__APP_BASE_PATH__"' in html or '<base href=' not in html or "document.querySelector('base')" not in html:
            raise SystemExit(f'Incorrect base-path initialization: {page}')
        assets = re.findall(r'(?:src|href)="\./(assets/[^"]+)"', html)
        if not assets or any(not (root / asset).is_file() for asset in assets):
            raise SystemExit(f'Missing static assets: {page}')
    print(f'Checked {len(routes) + 1} static route entries')


def scan(directory, production=False):
    path = Path(directory)
    if not path.is_dir():
        raise SystemExit(f'Missing build directory: {path}')
    files = [p for p in path.rglob('*') if p.is_file() and p.suffix in ('.js', '.html', '.json', '.css', '.svg')]
    if not files:
        raise SystemExit(f'No build files in {path}')
    for file in files:
        content = file.read_bytes()
        for name, pattern in PATTERNS.items():
            if pattern.search(content):
                raise SystemExit(f'{name} detected in {file}; inspect privately')
        if production and any(marker in content for marker in (b'keeper-demo', b'demo-key-1', b'demo-request-', b'age_seconds')):
            raise SystemExit(f'Demo-only marker found in production build: {file}')
    print(f'Checked {len(files)} build files in {path}; common-pattern scan is not exhaustive')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--demo')
    parser.add_argument('--production')
    args = parser.parse_args()
    check_fixture()
    check_latency_profile()
    if args.demo:
        scan(args.demo)
        check_routes(args.demo)
    if args.production:
        scan(args.production, production=True)


if __name__ == '__main__':
    main()
