#!/usr/bin/env python3
"""Ensure server exception logs are safe, persistent, and repairable.

Regression (2026-11-05): a client that aborts mid-response raises
ConnectionAbortedError (Windows WSAECONNABORTED 10053) out of
socketserver's unbuffered wfile.write. That must be silent, exactly
like BrokenPipeError / ConnectionResetError -- no ledger row, no 500
reply attempted. Before the fix the abort fell through to the generic
``except Exception`` in Handler.handle_one_request and was recorded as
an "unclassified_runtime_error" at socketserver.py:845 (write); all 100
rows in the Sentinel tail-100 window were that one class, all GETs on
read-only polling endpoints, all harmless, all noise.

Note on reproduction: a live-loopback RST test was tried and dropped.
Even with 1 KB send/receive buffers on both sides, a 178 KB body, and
the client not reading at all, the server's sendall never raised on
loopback in this environment (Windows loopback absorbs the write, or
the abort surfaces as a silently-caught sibling), so a loopback test
could not be made to fail before the fix and would have no regression
value. The mocked-wfile test below is the deterministic check: it
fails before the fix on the ConnectionAbortedError case only, and
passes after it.
"""
import json
import os
import sys
import tempfile
import unittest
from http.server import BaseHTTPRequestHandler
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import crumbs_hud as hud

# The three ways a client going away surfaces from a socket write.
# ConnectionAbortedError is the Windows RST case; it must be treated
# exactly like its two siblings.
ABORT_EXCEPTIONS = (BrokenPipeError, ConnectionResetError,
                    ConnectionAbortedError)


class RuntimeErrorLedgerTest(unittest.TestCase):
    def test_known_height_grid_failure_has_safe_repair_record(self):
        with tempfile.TemporaryDirectory(prefix="crumbs-runtime-ledger-") as temp:
            log_path = os.path.join(temp, "runtime-errors.jsonl")

            def cell_height():
                raise TypeError("unhashable type: dict; never persist this detail")

            try:
                cell_height()
            except TypeError as exc:
                with mock.patch.object(hud, "_RUNTIME_ERROR_LOG", log_path):
                    row = hud._record_runtime_error(
                        "GET", "/api/height-grid?secret=<redacted>", exc,
                        sys.exc_info()[2])

            self.assertTrue(os.path.isfile(log_path))
            self.assertEqual(row["code"], "object_instance_shape")
            self.assertEqual(row["path"], "/api/height-grid")
            self.assertIn("core.obj_tid", row["fix"])
            with open(log_path, encoding="utf-8") as stream:
                raw = stream.read()
            saved = json.loads(raw)
            self.assertEqual(saved["id"], row["id"])
            self.assertEqual(saved["version"], hud.APP_VERSION)
            self.assertNotIn("do-not-log", raw)
            self.assertNotIn("unhashable type", raw)

    def test_aborted_connection_is_silent_like_broken_pipe(self):
        """A client abort surfacing from wfile.write: no row, no 500."""
        for exc_type in ABORT_EXCEPTIONS:
            with self.subTest(exc_type=exc_type.__name__):
                with tempfile.TemporaryDirectory(
                        prefix="crumbs-runtime-ledger-") as temp:
                    log_path = os.path.join(temp, "runtime-errors.jsonl")
                    handler = object.__new__(hud.Handler)
                    handler.command = "GET"
                    handler.path = "/api/status"
                    handler._outgoing_cookies = []
                    # The abort, as it really surfaces: the socket write.
                    handler.wfile = mock.Mock()
                    handler.wfile.write.side_effect = exc_type(
                        "simulated client abort")

                    def _abort_from_write(*_args):
                        # The mock is not bound to the handler instance,
                        # so take the handler (and its mocked wfile)
                        # from the closure, not from the call args.
                        handler.wfile.write(b"{}")

                    with mock.patch.object(hud, "_RUNTIME_ERROR_LOG",
                                           log_path), \
                         mock.patch.object(hud.Handler, "_send_json") \
                             as send_json, \
                         mock.patch.object(BaseHTTPRequestHandler,
                                           "handle_one_request",
                                           side_effect=_abort_from_write), \
                         mock.patch.object(hud,
                                           "_server_served_first_request",
                                           True):
                        handler.handle_one_request()

                    self.assertFalse(
                        os.path.isfile(log_path),
                        "%s wrote a ledger row" % exc_type.__name__)
                    send_json.assert_not_called()


if __name__ == "__main__":
    unittest.main()
