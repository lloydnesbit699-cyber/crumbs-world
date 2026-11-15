#!/usr/bin/env python3
"""Loopback-only Groq gateway for Melody Prime.

The game process authenticates with a random bearer token. The Groq API key
is loaded only by this separate process and is never logged or returned.

v1.1 key chain (Lloyd, 2026-11-05): Prime used to hold exactly ONE Groq key
and latch the WHOLE brain for 24h when that one key was refused (401/403),
so one refused call became "my brain is resting, renew the key" even when
other keys were available. Now Prime holds a KEY LIST and cycles it:
  * keys come from GROQ_API_KEY, GROQ_API_KEYS (comma/semicolon separated),
    GROQ_API_KEY_FILE, and the C:\\Melody\\Melodys_API_Key file if present;
    duplicates are removed by fingerprint, order is kept, index 1..N.
  * a chat call tries each key once (pass 1), then cycles again (pass 2),
    so every key is tried at least twice before Prime declares all keys
    used. A latch tripped during THIS call does not block pass 2 of the
    same call; it blocks the NEXT call. A key latched before this call
    (cooldown/quarantine still running) is skipped, with its countdown.
  * each key has its OWN latch (until/kind/streak), persisted in
    prime-latch.json keyed by fingerprint, never by value. 401/403
    quarantines that key 24h, 429 rests it on the rate ladder.
  * /healthz reports every key: index, status (ready/cooldown/refused)
    and wait_seconds (cooldown countdown), so Melody's keys menu can show
    Lloyd how long until each key is ready again. No key value is ever
    logged, returned, or put in a status string.

v1.1.2 (Lloyd, 2026-11-05): _read_key_file returns ALL keys in the
file (see below). v1.1.1 (Lloyd, 2026-11-05, option A): _read_key_file strips the
`export NAME=...` prefix, exactly like melody_keys.clean_pasted().
C:\\Melody\\Melodys_API_Key on Harley holds `export GROQ_API_KEY=...`,
not a bare key; v1.1 read it verbatim, so the literal export line
entered the chain as a bogus third key (fp 4940ebfd...) that 401s
and quarantines 24h. v1.1.1 pulls the bare key out of it.

v1.1.2 (Lloyd, 2026-11-05): _read_key_file returns a LIST of every
key in the file, not just the first. C:\\Melody\\Melodys_API_Key
holds ONE export line (line 1) plus 9 bare gsk_ keys, blank-separated
(lines 3-19, 10 keys total, freshly pressed). v1.1.1 took only the
first EXPORT_RE match, so the other 9 were invisible to Prime even
though Lloyd's file was correct. v1.1.2 reads all 10, so Prime holds
11 Groq keys (DPAPI env + 10 file) and tries each twice per call.
"""

import argparse
import hmac
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


HOST = "127.0.0.1"
PORT = 8765
UPSTREAM = "https://api.groq.com/openai/v1/chat/completions"
MAX_REQUEST_BYTES = 512 * 1024
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
MAX_IN_FLIGHT = threading.BoundedSemaphore(4)
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)


def make_logger():
    os.makedirs(os.path.join(os.path.dirname(__file__), "..", "logs"),
                exist_ok=True)
    log_path = os.path.abspath(os.path.join(
        os.path.dirname(__file__), "..", "logs", "melody-prime.log"))
    logger = logging.getLogger("melody_prime")
    logger.setLevel(logging.INFO)
    logger.propagate = False
    if not logger.handlers:
        handler = RotatingFileHandler(log_path, maxBytes=1_000_000,
                                      backupCount=5, encoding="utf-8")
        handler.setFormatter(logging.Formatter(
            "%(asctime)s %(levelname)s %(message)s"))
        logger.addHandler(handler)
    return logger


LOG = make_logger()

# Burn protection, PER KEY: once Groq refuses or rate-limits a key, stop
# sending THAT key anything until its cooldown passes. A refused key stays
# latched across restarts (keyed by a hash, never the key). The other keys
# keep working: one refused key never latches the whole brain any more.
import hashlib  # noqa: E402

_LATCH_FILE = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "logs", "prime-latch.json"))
_LATCHES = {}  # fp -> {"until": float, "kind": str, "streak": int}
_LATCH_LOCK = threading.Lock()
_REFUSED_LADDER = (600, 1800, 7200, 21600)
_RATE_LADDER = (60, 300, 1800, 7200)
_DEFAULT_KEY_FILE = r"C:\Melody\Melodys_API_Key"


def _key_fp(key):
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]


def _latch_load_all():
    """Load per-key latch state. Migrates the old single-key file shape
    {"fp": ..., "until": ..., "kind": ..., "streak": ...} into per-key."""
    try:
        with open(_LATCH_FILE, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return
    with _LATCH_LOCK:
        if isinstance(data, dict) and isinstance(data.get("keys"), dict):
            for fp, entry in data["keys"].items():
                if isinstance(entry, dict):
                    _LATCHES[fp] = {"until": float(entry.get("until", 0)),
                                    "kind": str(entry.get("kind", "")),
                                    "streak": int(entry.get("streak", 0))}
        elif isinstance(data, dict) and data.get("fp"):
            _LATCHES[data["fp"]] = {"until": float(data.get("until", 0)),
                                    "kind": str(data.get("kind", "")),
                                    "streak": int(data.get("streak", 1))}


def _latch_save_all():
    try:
        with open(_LATCH_FILE, "w", encoding="utf-8") as f:
            json.dump({"version": 2, "keys": _LATCHES}, f)
    except OSError:
        pass


def _latch_trip(key, status, tripped_this_call=None):
    """Latch ONE key after a refusal/rate-limit. Returns the seconds it
    will rest. Trips at most once per call per key (tripped_this_call set),
    so pass 2 of the same call does not double-trip the ladder."""
    kind = "refused" if status in (401, 403) else "rate" if status == 429 else ""
    if not kind:
        return 0
    fp = _key_fp(key)
    with _LATCH_LOCK:
        if tripped_this_call is not None and fp in tripped_this_call:
            entry = _LATCHES.get(fp, {})
            return max(0, int(entry.get("until", 0) - time.time()))
        entry = _LATCHES.setdefault(fp, {"until": 0.0, "kind": "", "streak": 0})
        ladder = _REFUSED_LADDER if kind == "refused" else _RATE_LADDER
        streak = entry["streak"] if entry["kind"] == kind else 0
        secs = ladder[min(streak, len(ladder) - 1)]
        if kind == "refused":
            secs = max(secs, 24 * 3600)
        entry.update(until=time.time() + secs, kind=kind, streak=streak + 1)
        if tripped_this_call is not None:
            tripped_this_call.add(fp)
        _latch_save_all()
    LOG.warning("key %s latched for %d s after HTTP %d", fp[:8], secs, status)
    return secs


def _latch_ok(key):
    fp = _key_fp(key)
    with _LATCH_LOCK:
        entry = _LATCHES.get(fp)
        if entry and (entry["streak"] or entry["until"]):
            _LATCHES[fp] = {"until": 0.0, "kind": "", "streak": 0}
            _latch_save_all()


def _latch_wait(key):
    """(wait_seconds, kind) for one key. 0 means ready."""
    fp = _key_fp(key)
    with _LATCH_LOCK:
        entry = _LATCHES.get(fp, {})
        wait = max(0, int(entry.get("until", 0) - time.time()))
        return wait, entry.get("kind", "")


def _key_status(key):
    """Status string for one key, for /healthz and menus: ready, cooldown
    (rate-limited, resting), or refused (quarantined). Never a value."""
    wait, kind = _latch_wait(key)
    if wait <= 0:
        return "ready", 0, ""
    return ("refused" if kind == "refused" else "cooldown"), wait, kind


# Same stripping as melody_keys.clean_pasted() (melody_keys.py
# EXPORT_RE / clean_pasted): pull the bare key out of whatever was
# pasted/saved — quotes, 'Bearer ', 'export NAME=...', spaces and
# line breaks. Copied exactly, not a different parser, so Prime and
# melody_keys agree on what a key file holds.
EXPORT_RE = re.compile(r"""[A-Z_]*(?:KEY|TOKEN)\s*=\s*['"]?([^'"\s;#]+)['"]?""", re.I)


def _clean_key_texts(text):
    """Every bare key in a pasted/saved key text, in order, deduped.
    Same per-line logic as melody_keys._parse_all(): export-line
    values via EXPORT_RE, bare single-token lines / comma/semicolon/
    space-separated gsk_ tokens. Never logged/returned as values."""
    out, seen = [], set()

    def _add(value):
        value = (value or "").strip().strip("'\"")
        value = value.replace("Bearer ", "").replace("bearer ", "")
        value = "".join(value.split())
        if len(value) >= 8 and value not in seen:
            seen.add(value)
            out.append(value)

    for line in (text or "").splitlines():
        s = line.strip()
        if not s:
            continue
        matches = list(EXPORT_RE.finditer(s))
        if matches:
            for m in matches:
                _add(m.group(1))
            continue
        for part in re.split(r"[,;\s]+", s):
            part = part.strip("'\"")
            if not part or "=" in part:
                continue
            if part.startswith("gsk") or (len(s.split()) == 1 and 16 <= len(part) <= 512):
                _add(part)
    return out


def _clean_key_text(text):
    """Bare key out of a pasted/saved key line (first key only).
    Backward-compatible single-key helper; _clean_key_texts() is the
    multi-key version. Never logged/returned."""
    keys = _clean_key_texts(text)
    return keys[0] if keys else ""


def _read_key_file(path):
    """All keys in a key file, in file order (list, possibly empty).
    v1.1.2: was a single string (first key only). Callers must extend
    a key list with this, not append it as one key."""
    try:
        with open(path, encoding="utf-8") as f:
            return _clean_key_texts(f.read())
    except Exception:
        return []


def build_key_list():
    """The Groq key list, in order, index 1..N. Duplicates removed by
    fingerprint. Sources: GROQ_API_KEY, GROQ_API_KEYS, GROQ_API_KEY_FILE,
    and C:\\Melody\\Melodys_API_Key if present. Returns [(index, fp, value)].
    Values live only in memory, in this list; callers must never log them."""
    _latch_load_all()
    seen, keys = set(), []
    candidates = []
    primary = os.environ.get("GROQ_API_KEY", "").strip()
    if primary:
        candidates.append(primary)
    for part in os.environ.get("GROQ_API_KEYS", "").replace(";", ",").split(","):
        if part.strip():
            candidates.append(part.strip())
    key_file = os.environ.get("GROQ_API_KEY_FILE", "").strip() or _DEFAULT_KEY_FILE
    candidates.extend(_read_key_file(key_file))
    for value in candidates:
        fp = _key_fp(value)
        if fp in seen:
            continue
        seen.add(fp)
        keys.append((len(keys) + 1, fp, value))
    return keys


def key_status_list():
    """Safe-to-display per-key rows for /healthz and the keys menu:
    index, fingerprint prefix, status, wait_seconds (cooldown countdown).
    Never a key value."""
    rows = []
    for index, fp, value in build_key_list():
        status, wait, kind = _key_status(value)
        rows.append({"index": index, "fp": fp[:8], "status": status,
                     "wait_seconds": wait, "kind": kind})
    return rows


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False,
                      separators=(",", ":")).encode("utf-8")


def check_upstream():
    """Check Groq authentication and configured model without spending a call."""
    key = os.environ.get("GROQ_API_KEY", "").strip()
    model = os.environ.get("MELODY_PRIME_MODEL", "openai/gpt-oss-20b").strip()
    if not key:
        print("Groq key is not configured for Prime.", file=sys.stderr)
        return 2
    request = Request(
        "https://api.groq.com/openai/v1/models",
        headers={"Authorization": "Bearer " + key, "User-Agent": USER_AGENT})
    try:
        with urlopen(request, timeout=15) as response:
            data = json.load(response)
    except HTTPError as exc:
        print("Groq credential check failed (HTTP %d)." % exc.code,
              file=sys.stderr)
        return 3
    except (URLError, TimeoutError, OSError, ValueError) as exc:
        print("Groq credential check failed (%s)." % type(exc).__name__,
              file=sys.stderr)
        return 4
    models = data.get("data", []) if isinstance(data, dict) else []
    if not any(isinstance(row, dict) and row.get("id") == model for row in models):
        print("Groq accepted the credential, but the selected model is unavailable.",
              file=sys.stderr)
        return 5
    print("Groq credential accepted; selected model is available (key hidden).")
    return 0


class PrimeHandler(BaseHTTPRequestHandler):
    server_version = "MelodyPrime/1.1.2"
    sys_version = ""

    def log_message(self, _format, *_args):
        # Never log client addresses, headers, prompts, or credential material.
        return

    def send_json(self, status, value):
        data = json_bytes(value)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/healthz":
            self.send_json(404, {"ok": False, "error": "not found"})
            return
        token = os.environ.get("MELODY_PROXY_TOKEN", "").strip()
        model = os.environ.get("MELODY_PRIME_MODEL", "openai/gpt-oss-20b")
        rows = key_status_list()
        self.send_json(200, {"ok": True, "configured": bool(rows and token),
                             "provider": "groq", "model": model,
                             "keys": rows,
                             "all_keys_used": bool(rows) and all(
                                 r["status"] != "ready" for r in rows)})

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            self.send_json(404, {"ok": False, "error": "not found"})
            return
        expected = os.environ.get("MELODY_PROXY_TOKEN", "").strip()
        supplied = self.headers.get("Authorization", "")
        prefix = "Bearer "
        if not expected or not supplied.startswith(prefix) or not hmac.compare_digest(
                supplied[len(prefix):].strip(), expected):
            self.send_json(401, {"ok": False, "error": "unauthorized"})
            LOG.warning("request rejected: unauthorized")
            return
        keys = build_key_list()
        if not keys:
            self.send_json(503, {"ok": False, "error": "Prime is not configured"})
            LOG.error("request rejected: Groq credential missing")
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except (TypeError, ValueError):
            self.send_json(400, {"ok": False, "error": "invalid content length"})
            return
        if length <= 0 or length > MAX_REQUEST_BYTES:
            self.send_json(413, {"ok": False, "error": "request size not allowed"})
            return
        try:
            payload = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeDecodeError):
            self.send_json(400, {"ok": False, "error": "invalid JSON"})
            return
        if not isinstance(payload, dict) or not isinstance(payload.get("messages"), list):
            self.send_json(400, {"ok": False, "error": "invalid chat request"})
            return
        if payload.get("stream"):
            self.send_json(400, {"ok": False, "error": "streaming is not supported"})
            return
        payload["model"] = os.environ.get(
            "MELODY_PRIME_MODEL", "openai/gpt-oss-20b").strip()
        timeout = int(os.environ.get("MELODY_PRIME_TIMEOUT", "60"))
        body = json_bytes(payload)
        if not MAX_IN_FLIGHT.acquire(timeout=1):
            self.send_json(503, {"ok": False, "error": "Prime is busy"})
            return
        # Key chain: pass 1 tries each key once, pass 2 cycles again, so
        # every key is tried at least twice. A key latched BEFORE this
        # call is skipped with its countdown; a latch tripped DURING this
        # call does not block pass 2 of the same call. Pre-call latch
        # state is snapshotted so pass 2 knows what was already resting.
        pre_call_wait = {fp: _latch_wait(v)[0] for _, fp, v in keys}
        tripped_this_call = set()
        attempts = []  # (index, status, wait_seconds), status only
        try:
            for pass_no in (1, 2):
                for index, fp, api_key in keys:
                    if pre_call_wait.get(fp, 0) > 0 and fp not in tripped_this_call:
                        status, wait, _kind = _key_status(api_key)
                        attempts.append((index, status, wait))
                        continue
                    request = Request(
                        UPSTREAM, data=body,
                        headers={"Content-Type": "application/json",
                                 "Authorization": "Bearer " + api_key,
                                 "User-Agent": USER_AGENT})
                    started = time.monotonic()
                    try:
                        with urlopen(request, timeout=timeout) as response:
                            data = response.read(MAX_RESPONSE_BYTES + 1)
                            if len(data) > MAX_RESPONSE_BYTES:
                                raise ValueError("upstream response too large")
                            json.loads(data)
                            self.send_response(response.status)
                            self.send_header("Content-Type", "application/json; charset=utf-8")
                            self.send_header("Cache-Control", "no-store")
                            self.send_header("Content-Length", str(len(data)))
                            self.end_headers()
                            self.wfile.write(data)
                        LOG.info("upstream success key=%d pass=%d latency_ms=%d",
                                 index, pass_no, int((time.monotonic() - started) * 1000))
                        _latch_ok(api_key)
                        return
                    except HTTPError as exc:
                        # Do not relay upstream error bodies; they may contain request data.
                        LOG.warning("upstream HTTP failure key=%d pass=%d status=%d latency_ms=%d",
                                    index, pass_no, exc.code, int((time.monotonic() - started) * 1000))
                        wait = _latch_trip(api_key, exc.code, tripped_this_call)
                        attempts.append((index, "refused" if exc.code in (401, 403) else "cooldown" if exc.code == 429 else "timeout", wait))
                    except (URLError, TimeoutError, OSError, ValueError) as exc:
                        LOG.warning("upstream failure key=%d pass=%d type=%s latency_ms=%d",
                                    index, pass_no, type(exc).__name__, int((time.monotonic() - started) * 1000))
                        attempts.append((index, "timeout", 0))
            # Every key tried twice and still no answer: say so plainly,
            # with per-key status + countdown, so Melody tells Lloyd she
            # has used all the keys and he needs to get her more keys.
            rows = key_status_list()
            waits = [r["wait_seconds"] for r in rows if r["wait_seconds"] > 0]
            self.send_json(503, {"ok": False,
                                 "error": "Prime has used all Groq keys, tried each twice",
                                 "kind": "all_keys_used",
                                 "keys": rows,
                                 "attempts": [{"index": i, "status": s, "wait_seconds": w} for i, s, w in attempts],
                                 "retry_after": min(waits) if waits else 0})
        finally:
            MAX_IN_FLIGHT.release()


class PrimeServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check-upstream", action="store_true",
                        help="check Groq key and model availability without a chat completion")
    args = parser.parse_args()
    if args.check_upstream:
        return check_upstream()
    if not build_key_list():
        LOG.error("startup refused: Groq credential missing")
        return 2
    if not os.environ.get("MELODY_PROXY_TOKEN", "").strip():
        LOG.error("startup refused: bearer token missing")
        return 2
    try:
        server = PrimeServer((HOST, PORT), PrimeHandler)
    except OSError as exc:
        LOG.error("startup failed: %s", type(exc).__name__)
        return 3
    LOG.info("started host=%s port=%d provider=groq model=%s keys=%d",
             HOST, PORT, os.environ.get("MELODY_PRIME_MODEL", "openai/gpt-oss-20b"),
             len(build_key_list()))
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        LOG.info("stopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
