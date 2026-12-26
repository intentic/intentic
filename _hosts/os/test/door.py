"""As much of a sandbox as a computer meets when it connects: the door it enrolls at, and the one it dials after. And as
much of the platform as one meets that an organisation installs: who it is to be, and what makes a sandbox that one.

A machine under test reaches it at 10.0.2.2, as it reaches everything on its host.
"""
import http.server, json, threading, time, urllib.parse

KEY, ORGANISATION_KEY, CODE = "isk_test-key", "iok_test-key", "a1B2c3D4e5F"


class Door(http.server.ThreadingHTTPServer):
    def __init__(self):
        self.asked, self.dialled = [], []
        # The public name a sandbox is given, which nothing answers under; with none it is reached on its machine only.
        self.hostname = "box.e2e.test"
        super().__init__(("127.0.0.1", 0), Visit)
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def file(self, path, **more):
        """The file that sends a machine here, as the computer's card saves it."""
        path.write_text(json.dumps({"sandbox": f"http://10.0.2.2:{self.server_port}", "key": KEY, **more}) + "\n")
        return path

    def organisation_file(self, path, **more):
        """The one an organisation's admin saves."""
        path.write_text(json.dumps({"platform": f"http://10.0.2.2:{self.server_port}", "key": ORGANISATION_KEY, **more}) + "\n")
        return path

    def rings(self, limit):
        """Whether somebody dials within `limit` seconds from now."""
        before, until = len(self.dialled), time.time() + limit
        while len(self.dialled) == before and time.time() < until:
            time.sleep(0.2)
        return len(self.dialled) > before


class Visit(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        said = self.rfile.read(int(self.headers.get("content-length") or 0))
        if self.path.startswith("/setup/"):
            said, kind = dict(urllib.parse.parse_qsl(said.decode())), "text/plain"
        else:
            said, kind = json.loads(said or b"{}"), "application/json"
        key = self.headers.get("x-intentic-pair") or (self.headers.get("authorization") or "").removeprefix("Bearer ")
        first = not any(path == self.path for path, _, _ in self.server.asked)
        self.server.asked.append((self.path, key, said))
        code, answer = self.answer(first, said)
        self.send_response(code)
        self.send_header("content-type", kind)
        self.end_headers()
        self.wfile.write((answer if isinstance(answer, str) else json.dumps(answer)).encode())

    def answer(self, first, said):
        if self.path == "/setup/claim":
            # No account: these name an edge that is not there, and the sandbox runs without one.
            return 200, ("CONNECT_TOKEN=test-token\nSANDBOX_GRANT=none\nINGRESS_URL=https://ingress.e2e.test\n"
                         f"SANDBOX_HOSTNAME={self.server.hostname}\nOWNER_EMAIL=admin@e2e.test\nWEB_ORIGIN=http://localhost:47145\n")
        if self.path == "/setup/report":
            return 200, ""
        if self.path == "/org-computer":
            # Its edge has a bad moment, and is asked again.
            return (503, {"error": "the edge is busy"}) if first else (200, {"sandboxId": "s1", "name": said["name"], "setupCode": CODE, "expiresAt": "2030-01-01T00:00:00.000Z"})
        # A sandbox still sees the last install at first, and refuses this one until it does not.
        return (409, {"error": "connected already"}) if first else (200, {"id": "laptop", "token": "iht_test"})

    def do_GET(self):
        # Asked of a platform before anything is set up by it.
        if self.path == "/health":
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"status":"ok"}')
            return
        self.server.dialled.append(time.time())
        self.send_error(503)
