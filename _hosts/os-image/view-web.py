#!/usr/bin/env python3
"""Serve an editor build as https://app.intentic.dev to the VM view.sh boots, so its app opens the checkout's editor.

view.sh runs this in its runner container, next to QEMU, when `up` is given `--web DIR`. QEMU's user network takes the
guest's 10.0.2.2 to this container's loopback, so the guest reaches it at 10.0.2.2:443, and `view.sh pin-web` points
app.intentic.dev there inside the guest and makes it trust the CA that signed this certificate. The page's origin is
then exactly the one the platform's API admits (its CORS and cross-site guard trust app.intentic.dev alone), so a
sign-in and every call to api.intentic.dev work as they do from the released editor.

    view-web.py WEB_DIR TLS_DIR      WEB_DIR is `_editor/web/dist`; TLS_DIR holds server.crt and server.key

What the web image's entrypoint.sh does at start is done here once: env.js's placeholders filled (the API, analytics
off) and inlined into index.html. Every path that is not a file is index.html, so the router owns it, as nginx.conf has it.
"""
import http.server
import mimetypes
import os
import posixpath
import ssl
import sys
import urllib.parse

WEB, TLS = sys.argv[1], sys.argv[2]
LISTEN = ("127.0.0.1", 443)
ENV_PATH = "/assets/js/env.js"
# The values entrypoint.sh would be given in production, less analytics: an empty key switches PostHog off.
PLACEHOLDERS = {"$API_URL": "https://api.intentic.dev", "$POSTHOG_KEY": "", "$POSTHOG_UI_HOST": "https://us.posthog.com"}

for kind, name in ((".webmanifest", "application/manifest+json"), (".mjs", "text/javascript"), (".js", "text/javascript"),
                   (".wasm", "application/wasm"), (".svg", "image/svg+xml"), (".woff2", "font/woff2")):
    mimetypes.add_type(name, kind)


def read(path):
    with open(os.path.join(WEB, path.lstrip("/")), encoding="utf-8") as file:
        return file.read()


ENV = read(ENV_PATH)
for placeholder, value in PLACEHOLDERS.items():
    ENV = ENV.replace(placeholder, value)
INDEX = read("/index.html").replace('<script src="/assets/js/env.js"></script>', "<script>" + ENV + "</script>")


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def answer(self, status, body, kind, cache):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        path = posixpath.normpath(urllib.parse.unquote(urllib.parse.urlsplit(self.path).path))
        if path == ENV_PATH:
            return self.answer(200, ENV.encode(), "text/javascript", "no-store")
        file = os.path.join(WEB, path.lstrip("/"))
        if path not in ("/", "/index.html") and os.path.isfile(file):
            with open(file, "rb") as handle:
                body = handle.read()
            kind = mimetypes.guess_type(file)[0] or "application/octet-stream"
            # Hashed build files never change under their name; everything else is asked again (sw.js above all).
            return self.answer(200, body, kind, "public, max-age=31536000, immutable" if path.startswith("/assets/") else "no-cache")
        if path.startswith(("/assets/", "/fonts/", "/wire/")):
            return self.answer(404, b"not found\n", "text/plain", "no-store")
        return self.answer(200, INDEX.encode(), "text/html; charset=utf-8", "no-store")

    do_HEAD = do_GET

    def log_message(self, format, *args):  # noqa: A002 — the base class's own parameter name
        sys.stderr.write("view-web: " + (format % args) + "\n")


context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(os.path.join(TLS, "server.crt"), os.path.join(TLS, "server.key"))
server = http.server.ThreadingHTTPServer(LISTEN, Handler)
server.socket = context.wrap_socket(server.socket, server_side=True)
print(f"view-web: serving {WEB} as https://app.intentic.dev on {LISTEN[0]}:{LISTEN[1]}", flush=True)
server.serve_forever()
