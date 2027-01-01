"""An NVIDIA card that is not there, for a machine of vm.py: it says which one it is, and does nothing.

QEMU asks another program for everything such a device does (`vfio-user-pci`), and this is that program. The card has the PCI
ids, the memory windows and the number of its chip, which is all a driver sees before it tries to start it. That fails, so
what can be seen with it is which driver a PC chooses, that it loads, and what the PC does when it gets no picture.
"""
import json, pathlib, socket, struct, threading

CONFIG = 7
# As /sys calls them: the number a driver knows the card by, the one its chip gives, and the windows: registers, the card's
# memory, and a third.
GTX_1060 = (0x1C03, 0x136000A1)
RTX_2060 = (0x1F08, 0x166000A1)
GTX_780 = (0x1004, 0x0F0000A1)
WINDOWS = {0: 16 << 20, 1: 256 << 20, 3: 32 << 20}


class Card:
    """`args` is what QEMU gets for it. `reads` has where each register was read."""

    def __init__(self, folder, kind=GTX_1060):
        self.device, self.chip = kind
        self.path = pathlib.Path(folder) / "card"
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.unlink(missing_ok=True)
        self.args = ["-device", json.dumps({"driver": "vfio-user-pci", "id": "card", "socket": {"type": "unix", "path": str(self.path)}})]
        self.reads, self.registers = [], {}
        self.config = bytearray(256)
        # Its ids, a VGA controller, and two capabilities: its sleep, and that it is on PCI Express.
        struct.pack_into("<HHHH", self.config, 0, 0x10DE, self.device, 0, 0x10)
        self.config[8:12] = bytes([0xA1, 0, 0, 3])
        struct.pack_into("<HH", self.config, 0x2C, 0x10DE, 0x1000)
        self.config[0x34], self.config[0x3D] = 0x60, 1
        self.config[0x60:0x64] = bytes([0x01, 0x78, 0x03, 0])
        struct.pack_into("<BBHIHHI", self.config, 0x78, 0x10, 0, 0x0012, 0, 0, 0, 0x103)
        struct.pack_into("<H", self.config, 0x78 + 18, 0x1101)
        self.kinds = {0x10: (WINDOWS[0], 0), 0x14: (WINDOWS[1], 0xC), 0x1C: (WINDOWS[3], 0xC)}
        for at, (_, kind) in self.kinds.items():
            struct.pack_into("<I", self.config, at, kind)
        self.server = socket.socket(socket.AF_UNIX)
        self.server.bind(str(self.path))
        self.server.listen(1)
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        try:
            line, _ = self.server.accept()
            while True:
                number, command, size, flags, _ = struct.unpack("<HHIII", self.exactly(line, 16))
                asked = self.exactly(line, size - 16)
                answer = self.answer(command, asked)
                if not flags & 0x10:
                    wrong = 22 if answer is None else 0
                    answer = answer or b""
                    line.sendall(struct.pack("<HHIII", number, command, 16 + len(answer), 1 | (0x20 if wrong else 0), wrong) + answer)
        except (EOFError, OSError):
            # The machine is off.
            self.server.close()

    @staticmethod
    def exactly(line, size):
        got = b""
        while len(got) < size:
            more = line.recv(size - len(got))
            if not more:
                raise EOFError
            got += more
        return got

    def answer(self, command, asked):
        if command == 1:  # which version
            return asked[:4] + b'{"capabilities":{"max_msg_fds":8,"max_data_xfer_size":1048576}}\0'
        if command in (2, 3):  # which memory the machine has: none of it is ever read
            return asked if command == 3 else b""
        if command == 4:  # what it is: a PCI device with nine regions and five kinds of interrupt
            return struct.pack("<IIII", 16, 0b11, 9, 5)
        if command == 5:  # a region
            index = struct.unpack_from("<I", asked, 8)[0]
            size = 256 if index == CONFIG else WINDOWS.get(index, 0)
            return struct.pack("<IIIIQQ", 32, 0b11 if size else 0, index, 0, size, 0)
        if command == 7:  # a kind of interrupt: the one of old PCI
            index = struct.unpack_from("<I", asked, 8)[0]
            return struct.pack("<IIII", 16, 0b111 if index == 0 else 0, index, int(index == 0))
        if command in (8, 13):  # who hears of an interrupt, and starting it again
            return b""
        if command == 9:
            at, region, count = struct.unpack("<QII", asked[:16])
            return asked[:16] + self.read(region, at, count)
        if command == 10:
            at, region, count = struct.unpack("<QII", asked[:16])
            self.write(region, at, asked[16 : 16 + count])
            return asked[:16]
        return None

    def read(self, region, at, count):
        if region == CONFIG:
            return bytes(self.config[at : at + count]).ljust(count, b"\0")
        if region != 0:
            return bytes(count)
        self.reads.append(at)
        # The chip's number is there twice, and the second time in another form.
        word = self.registers.get(at & ~3, {0: self.chip, 0xA00: (self.chip >> 20) << 20 | 0xA1000}.get(at & ~3, 0))
        return struct.pack("<I", word)[at & 3 :][:count].ljust(count, b"\0")

    def write(self, region, at, what):
        if region == 0 and len(what) == 4:
            # It keeps what it is told, but for its number.
            if at not in (0, 0xA00):
                self.registers[at] = struct.unpack("<I", what)[0]
        if region != CONFIG:
            return
        for i, byte in enumerate(what):
            if at + i >= 0x40 or 0x04 <= at + i < 0x06 or 0x0C <= at + i < 0x28 or at + i == 0x3C:
                self.config[at + i] = byte
        for bar, (size, kind) in self.kinds.items():
            (low,) = struct.unpack_from("<I", self.config, bar)
            struct.pack_into("<I", self.config, bar, low & ~(size - 1) & 0xFFFFFFF0 | kind)
