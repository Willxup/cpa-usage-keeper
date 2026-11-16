import hashlib
import importlib.util
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'extract_latency_profile.py'
spec = importlib.util.spec_from_file_location('extract_latency_profile', SCRIPT)
profile = importlib.util.module_from_spec(spec)
spec.loader.exec_module(profile)


class LatencyProfileTest(unittest.TestCase):
    def test_aggregates_only_numeric_groups_and_keeps_source_read_only(self):
        with tempfile.TemporaryDirectory(prefix='keeper-profile-') as directory:
            db_path = Path(directory) / 'source.db'
            with sqlite3.connect(db_path) as db:
                db.execute('CREATE TABLE usage_events (failed INTEGER, ttft_ms INTEGER, latency_ms INTEGER, output_tokens INTEGER, auth_index TEXT, raw_message TEXT)')
                db.executemany('INSERT INTO usage_events VALUES (?, ?, ?, ?, ?, ?)',
                               [(0, 1100 + i, 4100 + i, 300, 'private-identity', 'secret-body') for i in range(25)]
                               + [(0, 20000, 120000, 2, 'private-identity', 'secret-body'),
                                  (1, 1100, 4100, 300, 'private-identity', 'secret-body'),
                                  (0, 5000, 1000, 300, 'private-identity', 'secret-body')])
            before = hashlib.sha256(db_path.read_bytes()).digest()
            result = profile.extract(db_path)
            self.assertEqual(result, profile.extract(db_path))
            self.assertEqual(hashlib.sha256(db_path.read_bytes()).digest(), before)
            self.assertEqual(result, {'version': 1, 'min_group_size': 20, 'cells': [[25, 1100, 3000, 300]]})
            encoded = json.dumps(result)
            for secret in ('private-identity', 'secret-body', 'auth_index', 'raw_message'):
                self.assertNotIn(secret, encoded)


if __name__ == '__main__':
    unittest.main()
