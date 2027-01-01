"""Printers for the system test, none of them real.

On a USB cable (`Cable`, outside of the machine): QEMU gives the machine whatever device speaks on a socket of its
(usbredir's protocol), and hanging up unplugs it. One is an old laser that keeps what it is sent, another a newer one that
is a whole printer on a network inside its cable (IPP over USB), which CUPS' own emulated printer plays behind it. A third is
an old scanner as far as anybody sees who does not speak with it.

On a network (`printers.py <address> <name> <service> <port> <what it says of itself>...`, inside the machine, in a network
of its own): says where a printer is to who asks everybody, as printers do.
"""
import socket, struct, sys, threading

HELLO, CONNECT, INTERFACES, ENDPOINTS, SET_CONFIGURATION, GET_CONFIGURATION, CONFIGURATION = 0, 1, 4, 5, 6, 7, 8
SET_ALT, GET_ALT, ALT, CANCEL, CONTROL, BULK = 9, 10, 11, 21, 100, 101
# What both ends must know of for the messages to have the shape used here: a version in CONNECT, packet sizes in ENDPOINTS,
# numbers of 64 bits, and lengths of 32.
SPEAKS = 1 << 1 | 1 << 4 | 1 << 5 | 1 << 6
CANCELLED, STALL = 1, 4


def text(words):
    raw = words.encode("utf-16le")
    return bytes([len(raw) + 2, 3]) + raw


class Cable:
    """`ways` are the printer's interfaces of class 7, each with a pair of endpoints: one of protocol 2 for an old one,
    several of protocol 4 for one that speaks IPP, each of which carries one connection to `behind`, a port here. What
    `speaks` nothing that prints has one interface of its maker's own."""

    def __init__(self, at, maker, model, serial, speaks, ids, behind=None):
        self.kind = (7, 1, 4 if behind else 2) if speaks else (255, 255, 255)
        self.maker, self.model, self.serial, self.ids, self.behind = maker, model, serial, ids, behind
        self.says = f"MFG:{maker};CMD:{speaks};MDL:{model};CLS:PRINTER;".encode()
        self.count = 2 if behind else 1
        self.got, self.lock = b"", threading.RLock()
        # For each way in: what the machine still waits to read, and what there is for it.
        self.wants, self.has, self.out = [[] for _ in range(self.count)], [b""] * self.count, [None] * self.count
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.connect(str(at))
        self.send(HELLO, 0, b"a printer of the test's".ljust(64, b"\0") + struct.pack("<I", SPEAKS), short=True)
        threading.Thread(target=self.listen, daemon=True).start()

    def unplug(self):
        self.sock.shutdown(socket.SHUT_RDWR)
        self.sock.close()

    def send(self, kind, number, body, short=False):
        head = struct.pack("<III", kind, len(body), number) if short else struct.pack("<IIQ", kind, len(body), number)
        with self.lock:
            try:
                self.sock.sendall(head + body)
            except OSError:
                pass

    def take(self, n):
        got = b""
        while len(got) < n:
            more = self.sock.recv(n - len(got))
            if not more:
                raise EOFError
            got += more
        return got

    def listen(self):
        try:
            kind, length, _ = struct.unpack("<III", self.take(12))
            self.take(length)
            self.plug()
            while True:
                kind, length, number = struct.unpack("<IIQ", self.take(16))
                self.hear(kind, number, self.take(length))
        except (EOFError, OSError):
            pass

    def plug(self):
        # Endpoints are told by number, those that go in after those that go out.
        kinds, of, size = [255] * 32, [0] * 32, [0] * 32
        kinds[0] = kinds[16] = 0
        size[0] = size[16] = 64
        for i in range(self.count):
            for at in (i + 1, 16 + i + 1):
                kinds[at], of[at], size[at] = 2, i, 512
        self.send(ENDPOINTS, 0, bytes(kinds) + bytes(32) + bytes(of) + struct.pack("<32H", *size))
        ways = lambda value: bytes([value] * self.count).ljust(32, b"\0")
        self.send(INTERFACES, 0, struct.pack("<I", self.count) + bytes(range(self.count)).ljust(32, b"\0") + b"".join(map(ways, self.kind)))
        self.send(CONNECT, 0, struct.pack("<BBBBHHH", 2, 0, 0, 0, *self.ids, 0x0100))

    def hear(self, kind, number, body):
        if kind == SET_CONFIGURATION or kind == GET_CONFIGURATION:
            self.send(CONFIGURATION, number, bytes([0, 1]))
        elif kind == SET_ALT or kind == GET_ALT:
            self.send(ALT, number, bytes([0, body[0], 0]))
        elif kind == CONTROL:
            self.control(number, body)
        elif kind == BULK:
            endpoint, _, low, stream, high = struct.unpack("<BBHIH", body[:10])
            if endpoint & 0x80:
                way = (endpoint & 0x7F) - 1
                with self.lock:
                    self.wants[way].append((number, low | high << 16))
                    self.feed(way)
            else:
                self.into(endpoint - 1, body[10:])
                self.send(BULK, number, body[:10])
        elif kind == CANCEL:
            with self.lock:
                for way, wants in enumerate(self.wants):
                    for want in [w for w in wants if w[0] == number]:
                        wants.remove(want)
                        self.send(BULK, number, struct.pack("<BBHIH", 0x81 + way, CANCELLED, 0, 0, 0))

    def feed(self, way):
        while self.wants[way] and self.has[way]:
            number, most = self.wants[way].pop(0)
            now, self.has[way] = self.has[way][:most], self.has[way][most:]
            self.send(BULK, number, struct.pack("<BBHIH", 0x81 + way, 0, len(now) & 0xFFFF, 0, len(now) >> 16) + now)

    def into(self, way, data):
        if not self.behind:
            self.got += data
            return
        if not self.out[way]:
            self.out[way] = socket.create_connection(("127.0.0.1", self.behind))
            threading.Thread(target=self.back, args=(way, self.out[way]), daemon=True).start()
        self.out[way].sendall(data)

    def back(self, way, line):
        try:
            while data := line.recv(16384):
                with self.lock:
                    self.has[way] += data
                    self.feed(way)
        except OSError:
            pass
        self.out[way] = None

    def control(self, number, body):
        _, request, kind, _, value, index, length = struct.unpack("<BBBBHHH", body[:10])
        answer = None
        if (kind, request) == (0x80, 6):
            answer = self.described(value >> 8, value & 0xFF)
        elif (kind, request) == (0xA1, 0):
            answer = struct.pack(">H", len(self.says) + 2) + self.says
        elif (kind, request) == (0xA1, 1):
            # Has paper, is chosen, no error.
            answer = b"\x18"
        elif kind == 0x80 and request == 0:
            answer = b"\x01\0"
        elif not kind & 0x80:
            answer = b""
        said = (answer or b"")[:length]
        self.send(CONTROL, number, struct.pack("<BBBBHHH", body[0], request, kind, STALL if answer is None else 0, value, index, len(said) if kind & 0x80 else length) + said)

    def described(self, kind, at):
        if kind == 1:
            return struct.pack("<BBHBBBBHHHBBBB", 18, 1, 0x0200, 0, 0, 0, 64, *self.ids, 0x0100, 1, 2, 3, 1)
        if kind == 2:
            body = b""
            for i in range(self.count):
                body += bytes([9, 4, i, 0, 2, *self.kind, 0])
                body += struct.pack("<BBBBHB", 7, 5, i + 1, 2, 512, 0) + struct.pack("<BBBBHB", 7, 5, 0x81 + i, 2, 512, 0)
            return struct.pack("<BBHBBBBB", 9, 2, 9 + len(body), self.count, 1, 0, 0xC0, 0) + body
        if kind == 3:
            return b"\x04\x03\x09\x04" if at == 0 else text([self.maker, self.model, self.serial][at - 1]) if at < 4 else None
        return None


def called(*labels):
    return b"".join(bytes([len(label)]) + label for label in (l.encode() for l in labels)) + b"\0"


def record(name, kind, data):
    return name + struct.pack(">HHIH", kind, 1 if kind == 12 else 0x8001, 120, len(data)) + data


def on_the_network(address, name, service, port, says):
    """Answers who asks for printers of its kind, there where the question came from."""
    kind = [service, "_tcp", "local"]
    host = called("printer", "local")
    answers = [
        record(called(*kind), 12, called(name, *kind)),
        record(called(name, *kind), 33, struct.pack(">HHH", 0, 0, port) + host),
        record(called(name, *kind), 16, b"".join(bytes([len(each.encode())]) + each.encode() for each in says)),
        record(host, 1, socket.inet_aton(address)),
    ]
    ears = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    ears.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    ears.bind(("", 5353))
    ears.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, socket.inet_aton("224.0.0.251") + socket.inet_aton(address))
    print("here", flush=True)
    while True:
        asked, who = ears.recvfrom(9000)
        if asked[2] & 0x80 or called(*kind) not in asked and called(name, *kind) not in asked:
            continue
        ears.sendto(asked[:2] + struct.pack(">HHHHH", 0x8400, 0, 1, 0, 3) + b"".join(answers), who)


if __name__ == "__main__":
    address, name, service, port, *says = sys.argv[1:]
    on_the_network(address, name, service, int(port), says)
