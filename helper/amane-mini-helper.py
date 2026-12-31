#!/usr/bin/env python3
"""Local Amane multi-window helper.

Listens only on 127.0.0.1 and launches detached mpv windows for Amane playback.
The helper is intentionally small and has no third-party Python dependencies.
"""
import argparse
import hmac
import json
import os
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

CONFIG = {}
LOCK = threading.Lock()
ACTIVE = {}
MPV_DEVNULL = subprocess.DEVNULL


def log(message):
    stamp = time.strftime("%Y-%m-%d %H:%M:%S")
    print("[%s] %s" % (stamp, message), flush=True)


def purge_locked():
    dead = [pid for pid, item in ACTIVE.items() if item["proc"].poll() is not None]
    for pid in dead:
        ACTIVE.pop(pid, None)


def start_window(payload):
    url = str(payload.get("url") or "")
    prefixes = CONFIG.get("allowed_url_prefixes") or []
    if not url or not any(url.startswith(prefix) for prefix in prefixes):
        raise ValueError("URL is not allowed")

    headers = payload.get("headers") or {}
    auth = str(headers.get("Authorization") or headers.get("authorization") or "")
    if not auth:
        raise ValueError("Authorization header is missing")

    title = str(payload.get("title") or "Amane 多窗").replace("\x00", " ")[:240]
    key = str(payload.get("key") or url)
    try:
        start = max(0.0, float(payload.get("start") or 0.0))
    except (TypeError, ValueError):
        start = 0.0

    with LOCK:
        purge_locked()
        for item in ACTIVE.values():
            if item["key"] == key:
                return {"ok": True, "pid": item["proc"].pid, "duplicate": True}

        index = len(ACTIVE)
        step = int(CONFIG.get("cascade_step", 30))
        base_x = int(CONFIG.get("initial_x", 40))
        base_y = int(CONFIG.get("initial_y", 40))
        per_row = max(1, int(CONFIG.get("cascade_per_row", 7)))
        offset = (index % per_row) * step
        x = base_x + offset
        y = base_y + offset
        width = int(CONFIG.get("width", 380))
        height = int(CONFIG.get("height", 214))

        args = [
            CONFIG["mpv"],
            "--no-config",
            "--no-terminal",
            "--force-window=yes",
            "--keep-open=no",
            "--osc=yes",
            "--ontop=yes",
            "--ontop-level=system",
            "--geometry=%dx%d+%d+%d" % (width, height, x, y),
            "--title=" + title,
            "--http-header-fields=Authorization: " + auth,
        ]
        if start >= 0.5:
            args.append("--start=%.2f" % start)
        args.extend(["--", url])

        try:
            proc = subprocess.Popen(
                args,
                stdin=MPV_DEVNULL,
                stdout=MPV_DEVNULL,
                stderr=MPV_DEVNULL,
                start_new_session=True,
                close_fds=True,
            )
        except OSError as exc:
            raise RuntimeError("mpv launch failed: %s" % exc) from exc
        ACTIVE[proc.pid] = {"proc": proc, "key": key, "title": title, "url": url, "started": time.time()}
        log("opened mpv pid=%s title=%s" % (proc.pid, title[:80]))
        return {"ok": True, "pid": proc.pid, "duplicate": False}


def close_all():
    with LOCK:
        items = list(ACTIVE.values())
        ACTIVE.clear()
    for item in items:
        proc = item["proc"]
        if proc.poll() is None:
            proc.terminate()
    for item in items:
        proc = item["proc"]
        try:
            proc.wait(timeout=1.5)
        except subprocess.TimeoutExpired:
            if proc.poll() is None:
                proc.kill()
    return len(items)


def status():
    with LOCK:
        purge_locked()
        return [
            {
                "pid": item["proc"].pid,
                "title": item["title"],
                "url": item["url"],
                "started": item["started"],
            }
            for item in ACTIVE.values()
        ]


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _send(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self):
        supplied = self.headers.get("X-Amane-Helper-Token", "")
        expected = str(CONFIG.get("token") or "")
        return bool(expected) and hmac.compare_digest(supplied, expected)

    def do_GET(self):
        if not self._authorized():
            self._send(401, {"ok": False, "error": "unauthorized"})
            return
        if self.path.split("?", 1)[0] == "/health":
            self._send(200, {"ok": True, "windows": len(status())})
        elif self.path.split("?", 1)[0] == "/status":
            self._send(200, {"ok": True, "windows": status()})
        else:
            self._send(404, {"ok": False, "error": "not found"})

    def do_POST(self):
        # Consume the request body before any response. Leaving a POST body
        # unread corrupts the next request on a keep-alive connection.
        try:
            length = max(0, min(int(self.headers.get("Content-Length", "0")), 1024 * 1024))
        except ValueError:
            length = 0
        raw = self.rfile.read(length) if length else b""
        if not self._authorized():
            self._send(401, {"ok": False, "error": "unauthorized"})
            return
        path = self.path.split("?", 1)[0]
        if path == "/close_all":
            count = close_all()
            self._send(200, {"ok": True, "closed": count})
            return
        if path != "/play":
            self._send(404, {"ok": False, "error": "not found"})
            return
        try:
            payload = json.loads(raw.decode("utf-8") or "{}")
            if not isinstance(payload, dict):
                raise ValueError("JSON body must be an object")
            result = start_window(payload)
            self._send(200, result)
        except Exception as exc:
            log("play request failed: %s" % exc)
            self._send(400, {"ok": False, "error": str(exc)})

    def log_message(self, fmt, *args):
        pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    args = parser.parse_args()
    with open(args.config, "r", encoding="utf-8") as handle:
        CONFIG.update(json.load(handle))
    server = ThreadingHTTPServer(("127.0.0.1", int(CONFIG.get("port", 8766))), Handler)
    log("listening on 127.0.0.1:%s" % CONFIG.get("port", 8766))
    server.serve_forever()


if __name__ == "__main__":
    main()
