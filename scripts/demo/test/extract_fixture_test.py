import hashlib
import importlib.util
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'extract_fixture.py'
spec = importlib.util.spec_from_file_location('extract_fixture', SCRIPT)
extract = importlib.util.module_from_spec(spec)
spec.loader.exec_module(extract)


class FixtureExtractionTest(unittest.TestCase):
    def test_small_database_whitelist_mapping_and_read_only(self):
        with tempfile.TemporaryDirectory(prefix='keeper-fixture-') as directory:
            db_path = Path(directory) / 'source.db'
            with sqlite3.connect(db_path) as db:
                db.execute('CREATE TABLE usage_events (id INTEGER, timestamp TEXT, model TEXT, auth_index TEXT, api_group_key TEXT, auth_type INTEGER, failed INTEGER, latency_ms INTEGER, ttft_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER, cache_read_tokens INTEGER, cache_creation_tokens INTEGER, total_tokens INTEGER, cost_usd REAL, cost_available INTEGER, raw_message TEXT, request_id TEXT)')
                rows = [(1, '2025-01-01T00:00:00Z', 'private-model', 'private-credential', 'private-key', 1, 0, 400, 100, 10, 3, 0, 2, 0, 13, 0.01, 1, 'sentinel-secret', 'sentinel-request'),
                        (2, '2025-01-01T00:10:00Z', 'private-model', 'private-credential', 'private-key', 1, 1, 300, 120, 12, 4, 0, 1, 0, 16, 0.02, 1, 'sentinel-secret', 'sentinel-request')]
                db.executemany('INSERT INTO usage_events VALUES (' + ','.join('?' for _ in rows[0]) + ')', rows)
            before = hashlib.sha256(db_path.read_bytes()).digest()
            result = extract.extract(db_path, stride=1)
            self.assertEqual(result, extract.extract(db_path, stride=1))
            self.assertEqual(before, hashlib.sha256(db_path.read_bytes()).digest())
            self.assertEqual(len(result['events']), 2)
            a, b = result['events']
            self.assertEqual((a['model'], a['identity'], a['key']), (b['model'], b['identity'], b['key']))
            self.assertEqual({a['age_seconds'], b['age_seconds']}, {0, 600})
            encoded = json.dumps(result)
            for secret in ('private-model', 'private-credential', 'private-key', 'sentinel-secret', 'sentinel-request'):
                self.assertNotIn(secret, encoded)
            self.assertNotIn('request_id', encoded)
            self.assertNotIn('raw_message', encoded)


if __name__ == '__main__':
    unittest.main()
