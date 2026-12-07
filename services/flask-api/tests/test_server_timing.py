"""
SDA-B09: every response carries a Server-Timing header with total and
database time.

Reuses the offline Supabase fake from test_user_routes_auth.py, so nothing
here reaches the real project.

Run:  python -m unittest discover -s services/flask-api/tests -v
"""

import re
import unittest

from test_user_routes_auth import FLASK_APP, GARBAGE, _reset

SERVER_TIMING = re.compile(r"^total;dur=\d+(\.\d+)?, db;dur=\d+(\.\d+)?;desc=.\d+ queries.$")


def _parts(header):
    total, db = header.split(", ")
    return float(total.split("=")[1]), float(db.split("=")[1].split(";")[0])


class TestServerTiming(unittest.TestCase):
    def setUp(self):
        _reset()
        self.client = FLASK_APP.test_client()

    def test_public_route_has_header(self):
        resp = self.client.get("/api/health")
        self.assertEqual(resp.status_code, 200)
        self.assertRegex(resp.headers["Server-Timing"], SERVER_TIMING)

    def test_database_route_has_header(self):
        resp = self.client.get("/api/bundle")
        self.assertRegex(resp.headers["Server-Timing"], SERVER_TIMING)

    def test_refused_request_still_has_header(self):
        resp = self.client.get("/api/admin/health", headers=GARBAGE)
        self.assertEqual(resp.status_code, 401)
        self.assertRegex(resp.headers["Server-Timing"], SERVER_TIMING)

    def test_database_time_is_never_more_than_total(self):
        resp = self.client.get("/api/bundle")
        total, db = _parts(resp.headers["Server-Timing"])
        self.assertLessEqual(db, total)


if __name__ == "__main__":
    unittest.main()