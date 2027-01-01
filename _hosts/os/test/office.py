"""What stands in an office, for the system test, none of it real: a scanner, and a door in front of a printer.

    office.py <address> <port> [--scans] [--behind PORT] [--who FILE] [--way basic|md5|sha-256] [--pages] [--tls]

With `--scans` it is a scanner that speaks eSCL, as those do that need no driver: a glass, and a feeder that turns the paper.
What goes to anything else than the scanner is passed on to the printer `--behind` it (CUPS' emulated one), to which it also
is the door: with `--who`, a file with `name:password` in it, it lets in nobody but them, or with `--pages` lets anybody ask
and only them print, as many do.

What is in the feeder and what becomes of it is said at /office?sheets=3&jam=2&slow=20: a jam once two sheets are through,
pages that take 20 s. Every request is a line on standard output, with who was let in.
"""
import argparse, base64, hashlib, http.client, http.server, io, pathlib, re, ssl, sys, threading, time, urllib.parse, uuid
from xml.etree import ElementTree

from PIL import Image, ImageDraw

SCAN, PWG = "http://schemas.hp.com/imaging/escl/2011/05/03", "http://www.pwg.org/schemas/2010/12/sm"
# What prints, by the number of the IPP request: Print-Job, Validate-Job, Create-Job, Send-Document.
PRINTS = (2, 4, 5, 6)

ways = argparse.ArgumentParser()
ways.add_argument("address")
ways.add_argument("port", type=int)
ways.add_argument("--scans", action="store_true")
ways.add_argument("--behind", type=int)
ways.add_argument("--who")
ways.add_argument("--way", choices=("basic", "md5", "sha-256"), default="basic")
ways.add_argument("--pages", action="store_true")
ways.add_argument("--tls", action="store_true")
given = ways.parse_args()

now = {"sheets": 0, "jam": 0, "slow": 0, "asleep": 1}
jobs, lock = {}, threading.Lock()


def known():
    """Whom it knows now: a printer's password changes under those who print on it."""
    return pathlib.Path(given.who).read_text().strip() if given.who else ""


def source(name, high, most):
    """A source as the capabilities list it: paper up to 216 mm wide and `high` 1/300 in long."""
    return (f"<scan:{name}><scan:MinWidth>16</scan:MinWidth><scan:MaxWidth>2550</scan:MaxWidth><scan:MinHeight>16</scan:MinHeight><scan:MaxHeight>{high}</scan:MaxHeight>"
            "<scan:SettingProfiles><scan:SettingProfile><scan:ColorModes><scan:ColorMode>Grayscale8</scan:ColorMode><scan:ColorMode>RGB24</scan:ColorMode></scan:ColorModes>"
            "<scan:DocumentFormats><pwg:DocumentFormat>application/pdf</pwg:DocumentFormat><pwg:DocumentFormat>image/jpeg</pwg:DocumentFormat></scan:DocumentFormats>"
            "<scan:SupportedResolutions><scan:DiscreteResolutions>"
            + "".join(f"<scan:DiscreteResolution><scan:XResolution>{dpi}</scan:XResolution><scan:YResolution>{dpi}</scan:YResolution></scan:DiscreteResolution>" for dpi in (75, 200, 300, 600) if dpi <= most)
            + f"</scan:DiscreteResolutions></scan:SupportedResolutions></scan:SettingProfile></scan:SettingProfiles></scan:{name}>")


def whole(kind, inner):
    return f'<?xml version="1.0" encoding="UTF-8"?>\n<scan:{kind} xmlns:scan="{SCAN}" xmlns:pwg="{PWG}"><pwg:Version>2.63</pwg:Version>{inner}</scan:{kind}>'.encode()


def capabilities():
    return whole("ScannerCapabilities", "<pwg:MakeAndModel>HP OfficeJet Pro 9010 series</pwg:MakeAndModel><pwg:SerialNumber>TH0123</pwg:SerialNumber>"
                 f"<scan:Platen>{source('PlatenInputCaps', 3508, 600)}</scan:Platen><scan:Adf>{source('AdfSimplexInputCaps', 4200, 300)}{source('AdfDuplexInputCaps', 4200, 300)}</scan:Adf>")


def state():
    with lock:
        stack = "Jam" if now["jam"] < 0 else "Loaded" if now["sheets"] else "Empty"
        return whole("ScannerStatus", f"<pwg:State>{'Processing' if jobs else 'Idle'}</pwg:State><scan:AdfState>ScannerAdf{stack}</scan:AdfState>")


class Job:
    """One order: what it says of the page, and how many sides were handed over."""

    def __init__(self, order):
        said = ElementTree.fromstring(order)
        word = lambda name: next((e.text for e in said.iter() if e.tag.endswith("}" + name)), "")
        self.dpi, self.color = int(word("XResolution")), word("ColorMode") == "RGB24"
        self.size = tuple(int(word(side)) * self.dpi // 300 for side in ("Width", "Height"))
        self.feeder, self.both = word("InputSource") == "Feeder", word("Duplex") == "true"
        self.sides, self.asked = 0, 0
        assert word("DocumentFormat") == "image/jpeg", order

    def page(self):
        """The next side, or None after the last: a page with its number on it in bars, black at the top left."""
        if self.feeder and (not self.both or self.sides % 2 == 0):
            with lock:
                if now["jam"] > 0 and now["jam"] * (1 + self.both) == self.sides:
                    now["jam"] = -1
                if now["jam"] < 0 or not now["sheets"]:
                    return None
                now["sheets"] -= 1
        elif not self.feeder and self.sides:
            return None
        self.sides += 1
        wide, high = self.size
        picture = Image.new("RGB" if self.color else "L", self.size, "white")
        draw = ImageDraw.Draw(picture)
        draw.rectangle((0, 0, wide // 10, high // 20), "black")
        for bar in range(self.sides):
            draw.rectangle((wide // 5, high * (3 + 2 * bar) // 40, wide * 4 // 5, high * (4 + 2 * bar) // 40), "blue" if self.color else "gray")
        out = io.BytesIO()
        # Without its resolution, as many write it.
        picture.save(out, "JPEG", quality=80)
        return out.getvalue()


def hashed(way, *parts):
    return hashlib.new(way.replace("-", ""), ":".join(parts).encode()).hexdigest()


class Office(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def say(self, status, body=b"", kind="text/xml", **headers):
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name.replace("_", "-"), value)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        sys.stdout.write(f"{self.command} {urllib.parse.urlsplit(self.path).path} {status} {self.let_in() or '-'}\n")
        sys.stdout.flush()

    def let_in(self):
        """Whom it knows by what they sent, if anybody."""
        name, _, password = known().partition(":")
        way, _, told = self.headers.get("Authorization", "").partition(" ")
        if given.way == "basic":
            return name if way == "Basic" and base64.b64decode(told) == known().encode() else None
        if way != "Digest":
            return None
        says = {key: plain or quoted for key, quoted, plain in re.findall(r'(\w+)=(?:"([^"]*)"|([^\s,]+))', told)}
        who = hashed(given.way, name, "office", password)
        what = hashed(given.way, self.command, says.get("uri", ""))
        right = hashed(given.way, who, says.get("nonce", ""), says.get("nc", ""), says.get("cnonce", ""), "auth", what) if "qop" in says else hashed(given.way, who, says.get("nonce", ""), what)
        return name if says.get("username") == name and says.get("nonce") == "n0nce" and says.get("response") == right else None

    def asks(self):
        ask = 'Basic realm="office"' if given.way == "basic" else f'Digest realm="office", qop="auth", nonce="n0nce", algorithm={given.way.upper()}'
        self.close_connection = True
        self.say(401, b"", WWW_Authenticate=ask, Connection="close")

    def stays_out(self):
        return given.who and not given.pages and not self.path.startswith("/office") and not self.let_in()

    def handle_expect_100(self):
        if self.stays_out():
            self.asks()
            return False
        return super().handle_expect_100()

    def body(self):
        if self.headers.get("Transfer-Encoding", "").lower() != "chunked":
            return self.rfile.read(int(self.headers.get("Content-Length", 0)))
        out = b""
        while size := int(self.rfile.readline().split(b";")[0], 16):
            out += self.rfile.read(size)
            self.rfile.readline()
        self.rfile.readline()
        return out

    def handle_any(self):
        at = urllib.parse.urlsplit(self.path)
        sent = self.body()
        if at.path == "/office":
            with lock:
                now.update({key: int(value) for key, value in urllib.parse.parse_qsl(at.query)})
            return self.say(200)
        if self.stays_out() or given.who and given.pages and at.path.startswith("/ipp") and int.from_bytes(sent[2:4]) in PRINTS and not self.let_in():
            return self.asks()
        if given.scans and at.path.startswith("/eSCL/"):
            return self.scanner(at.path[6:], sent)
        if given.behind:
            return self.printer(sent)
        self.say(404)

    do_GET = do_POST = do_DELETE = handle_any

    def printer(self, sent):
        line = http.client.HTTPConnection("127.0.0.1" if given.address == "127.0.0.1" else given.address, given.behind, timeout=60)
        line.request(self.command, self.path, sent, {"Content-Type": self.headers.get("Content-Type", "application/ipp"), "Host": f"{given.address}:{given.behind}"})
        answer = line.getresponse()
        self.say(answer.status, answer.read(), answer.headers.get("Content-Type", "application/ipp"))

    def scanner(self, what, sent):
        if what == "ScannerCapabilities":
            return self.say(200, capabilities())
        if what == "ScannerStatus":
            return self.say(200, state())
        if what == "ScanJobs":
            job = Job(sent)
            with lock:
                # Whoever comes first hears that it is not ready yet.
                if now["asleep"]:
                    now["asleep"] = 0
                    return self.say(503)
                if jobs or job.feeder and (not now["sheets"] or now["jam"] < 0):
                    return self.say(409)
                number = str(uuid.uuid4())
                jobs[number] = job
            # An address nobody can reach it at, as some say.
            return self.say(201, Location=f"http://localhost/eSCL/ScanJobs/{number}")
        number, _, rest = what.removeprefix("ScanJobs/").partition("/")
        job = jobs.get(number)
        if not job:
            return self.say(404)
        if self.command == "DELETE":
            jobs.pop(number, None)
            return self.say(200)
        if rest == "NextDocument":
            job.asked += 1
            if job.asked == 1:
                return self.say(503)
            until = time.time() + now["slow"]
            while time.time() < until:
                if number not in jobs:
                    return self.say(404)
                time.sleep(0.05)
            page = job.page()
            if not page:
                jobs.pop(number, None)
                return self.say(404)
            return self.say(200, page, "image/jpeg")
        self.say(404)


def secured(server):
    """As a printer has it: a certificate it made itself, which nobody vouches for."""
    import datetime, tempfile
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    key, name = ec.generate_private_key(ec.SECP256R1()), x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "printer.local")])
    start = datetime.datetime(2020, 1, 1)
    paper = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(1).not_valid_before(start)
             .not_valid_after(start + datetime.timedelta(days=36500)).add_extension(x509.SubjectAlternativeName([x509.DNSName("printer.local")]), False).sign(key, hashes.SHA256()))
    with tempfile.NamedTemporaryFile() as f:
        f.write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()) + paper.public_bytes(serialization.Encoding.PEM))
        f.flush()
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(f.name)
    server.socket = context.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)


if __name__ == "__main__":
    http.server.ThreadingHTTPServer.request_queue_size = 32
    server = http.server.ThreadingHTTPServer((given.address, given.port), Office)
    if given.tls:
        secured(server)
    print("here", flush=True)
    server.serve_forever()
