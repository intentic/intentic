"""As much of a sandbox as a computer meets when it connects: the door it enrolls at, and the one it dials after.

A machine under test reaches it at 10.0.2.2, as it reaches everything on its host.
"""
import http.server, json, threading, time

KEY = "isk_test-key"


class Door(http.server.ThreadingHTTPServer):
    def __init__(self):
        self.asked, self.dialled = [], []
        super().__init__(("127.0.0.1", 0), Visit)
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def file(self, path):
        """The file that sends a machine here, as the computer's card saves it."""
        path.write_text(json.dumps({"sandbox": f"http://10.0.2.2:{self.server_port}", "key": KEY}) + "\n")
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
        said = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
        self.server.asked.append((self.path, self.headers.get("x-intentic-pair"), said))
        # A sandbox still sees the last install at first, and refuses this one until it does not.
        code, answer = (409, {"error": "connected already"}) if len(self.server.asked) == 1 else (200, {"id": "laptop", "token": "iht_test"})
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(answer).encode())

    def do_GET(self):
        self.server.dialled.append(time.time())
        self.send_error(503)
