"""An editor build, served as https://app.intentic.dev to a machine of view.py's, so that its app opens this one.

The page then has the one origin the platform's API admits, so signing in and every call to api.intentic.dev work as they
do from the released editor. The machine reaches this at 10.0.2.2, which QEMU takes to the loopback of where it runs, and
view.py makes it look there for that name and trust the certificate.

What the web image's entrypoint.sh does at its start is done here once: env.js is filled in (the API, and no analytics)
and put into index.html. Every path that is no file is index.html, as nginx.conf has it.
"""
import http.server, mimetypes, pathlib, posixpath, ssl, subprocess, threading, urllib.parse

ENV = "/assets/js/env.js"
FILLED = {"$API_URL": "https://api.intentic.dev", "$POSTHOG_KEY": "", "$POSTHOG_UI_HOST": "https://us.posthog.com"}

for kind, ending in {"application/manifest+json": ".webmanifest", "text/javascript": ".mjs", "application/wasm": ".wasm", "font/woff2": ".woff2"}.items():
    mimetypes.add_type(kind, ending)


def serve(web, tls):
    """Serves the build in the folder `web` from now on, and answers the certificate that vouches for it."""
    web, tls = pathlib.Path(web), pathlib.Path(tls)
    env = (web / ENV[1:]).read_text()
    for name, value in FILLED.items():
        env = env.replace(name, value)
    index = (web / "index.html").read_text().replace(f'<script src="{ENV}"></script>', f"<script>{env}</script>")

    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def answer(self, status, body, kind, cache):
            self.send_response(status)
            for name, value in {"Content-Type": kind, "Content-Length": len(body), "Cache-Control": cache, "X-Content-Type-Options": "nosniff"}.items():
                self.send_header(name, str(value))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def do_GET(self):
            path = posixpath.normpath(urllib.parse.unquote(urllib.parse.urlsplit(self.path).path))
            file = web / path.lstrip("/")
            if path == ENV:
                return self.answer(200, env.encode(), "text/javascript", "no-store")
            if path not in ("/", "/index.html") and file.is_file():
                kind = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
                # A built file never changes under its name; everything else is asked for again (sw.js above all).
                return self.answer(200, file.read_bytes(), kind, "public, max-age=31536000, immutable" if path.startswith("/assets/") else "no-cache")
            if path.startswith(("/assets/", "/fonts/", "/wire/")):
                return self.answer(404, b"not found\n", "text/plain", "no-store")
            return self.answer(200, index.encode(), "text/html; charset=utf-8", "no-store")

        do_HEAD = do_GET

        def log_message(self, *_):
            pass

    tls.mkdir(exist_ok=True)

    def certificate(name, *more):
        subprocess.run(
            ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "30", "-subj", f"/CN={name}", *more,
             "-keyout", tls / f"{name}.key", "-out", tls / f"{name}.pem"], check=True, stderr=subprocess.DEVNULL)
        return tls / f"{name}.pem", tls / f"{name}.key"

    # Two of them: the app's own client takes none that vouches for itself.
    authority, key = certificate("intentic-os-view")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(*certificate("app.intentic.dev", "-CA", authority, "-CAkey", key, "-addext", "subjectAltName=DNS:app.intentic.dev",
                                         "-addext", "basicConstraints=critical,CA:FALSE"))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 443), Handler)
    # Whoever hangs up is no news.
    server.handle_error = lambda *_: None
    server.socket = context.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return authority.read_text()
