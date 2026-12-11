#!/usr/bin/python3
"""ubunraid STUB API -- placeholder for the real Go daemon.

Serves exactly the endpoints the ISO pipeline end-to-end test asserts:

  GET /api/status  -> 200 application/json
                      {"need_password": true, "stub": true, ...}
  GET /            -> 200 text/plain (human sanity check)
  anything else    -> 404 application/json

The real daemon (ARCHITECTURE.md "Web stack") answers /api/status from
/run runtime state; the stub reports whether ubunraid-firstboot.service
managed to write its stamp, which lets verify-iso.sh assert that
first-boot units ran on the installed system.
"""

import http.server
import json
import os
import socket
import socketserver

PORT = int(os.environ.get("UBUNRAID_STUB_PORT", "80"))
FIRSTBOOT_STAMP = "/run/ubunraid/firstboot.stamp"
VERSION_FILE = "/usr/share/ubunraid/STUB"


def stub_version():
    try:
        with open(VERSION_FILE, encoding="utf-8") as fh:
            return fh.read().strip()
    except OSError:
        return "unknown"


def status_payload():
    return {
        "need_password": True,
        "stub": True,
        "version": stub_version(),
        "hostname": socket.gethostname(),
        "firstboot_ok": os.path.exists(FIRSTBOOT_STAMP),
        "arrays": [],
    }


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "ubunraid-stub/0.0.0"
    protocol_version = "HTTP/1.1"

    def _send(self, code, body, ctype):
        raw = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):  # noqa: N802 (http.server API)
        path = self.path.split("?", 1)[0].rstrip("/") or "/"
        if path == "/api/status":
            self._send(200, json.dumps(status_payload()) + "\n", "application/json")
        elif path == "/":
            self._send(
                200,
                "ubunraid stub -- real UI ships with the ubunraid package\n",
                "text/plain; charset=utf-8",
            )
        else:
            self._send(404, json.dumps({"error": "not found"}) + "\n", "application/json")

    def log_message(self, format, *args):  # noqa: A002 (http.server API)
        return


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    with Server(("0.0.0.0", PORT), Handler) as srv:
        srv.serve_forever()


if __name__ == "__main__":
    main()
