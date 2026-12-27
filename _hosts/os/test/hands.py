"""What a virtual machine has none of, run in a container in it with the machine's own devices and its owner's screen:

hands.py lid     a laptop's lid, closed or opened by a line on stdin
hands.py type X  a program of the owner's that types X and Enter into the screen by itself, the way an agent's would
"""
import array, fcntl, os, socket, struct, sys, time


def lid():
    fd = os.open("/dev/uinput", os.O_WRONLY)
    set_ev, set_sw, setup, create = 0x40045564, 0x4004556D, 0x405C5503, 0x5501
    ev_syn, ev_sw, sw_lid = 0, 5, 0
    fcntl.ioctl(fd, set_ev, ev_sw)
    fcntl.ioctl(fd, set_sw, sw_lid)
    fcntl.ioctl(fd, setup, struct.pack("HHHH80sI", 0x19, 1, 1, 1, b"Lid Switch", 0))
    fcntl.ioctl(fd, create)
    print("there", flush=True)
    for line in sys.stdin:
        for kind, code, value in ((ev_sw, sw_lid, line.strip() == "closed"), (ev_syn, 0, 0)):
            os.write(fd, struct.pack("llHHi", 0, 0, kind, code, value))


KEYMAP = b"""xkb_keymap {
xkb_keycodes { include "evdev+aliases(qwerty)" }; xkb_types { include "complete" };
xkb_compatibility { include "complete" }; xkb_symbols { include "pc+us+inet(evdev)" };
};\0"""
# The digits and Enter, as the keyboard's own codes.
CODES = {**{str(n): n + 1 for n in range(1, 10)}, "0": 11, "\n": 28}


def types(text):
    """zwp_virtual_keyboard_v1, spoken by hand: what wtype speaks."""
    way = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    way.connect(f"{os.environ['XDG_RUNTIME_DIR']}/{os.environ['WAYLAND_DISPLAY']}")

    def ask(to, op, body=b"", fds=()):
        way.sendmsg([struct.pack("=IHH", to, op, 8 + len(body)) + body], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", fds))] if fds else [])

    def word(text):
        text = text.encode() + b"\0"
        return struct.pack("=I", len(text)) + text + b"\0" * (-len(text) % 4)

    ask(1, 1, struct.pack("=I", 2))  # the registry, as 2
    ask(1, 0, struct.pack("=I", 3))  # and an answer once it was all said, as 3
    said, globals_, done = b"", {}, False
    while not done:
        said += way.recv(65536)
        while len(said) >= 8:
            who, op, size = struct.unpack_from("=IHH", said)
            if len(said) < size:
                break
            if who == 2 and op == 0:
                name, long = struct.unpack_from("=II", said, 8)
                globals_[said[16 : 16 + long - 1].decode()] = name
            done |= who == 3
            said = said[size:]
    for at, (kind, version) in enumerate((("wl_seat", 1), ("zwp_virtual_keyboard_manager_v1", 1)), 4):
        ask(2, 0, struct.pack("=I", globals_[kind]) + word(kind) + struct.pack("=II", version, at))
    ask(5, 0, struct.pack("=II", 4, 6))
    keymap = os.memfd_create("keymap")
    os.write(keymap, KEYMAP)
    ask(6, 0, struct.pack("=II", 1, len(KEYMAP)), [keymap])
    for at, letter in enumerate(text + "\n"):
        for down in (1, 0):
            ask(6, 1, struct.pack("=III", at * 40 + 20 * (1 - down), CODES[letter], down))
            time.sleep(0.02)
    time.sleep(0.5)
    # What the compositor thought of it: an error is a message from the display itself.
    way.settimeout(0.5)
    try:
        said = way.recv(65536)
    except TimeoutError:
        said = b""
    assert not said or struct.unpack_from("=IHH", said)[:2] != (1, 0), said
    print("typed", flush=True)


if sys.argv[1] == "lid":
    lid()
else:
    types(sys.argv[2])
