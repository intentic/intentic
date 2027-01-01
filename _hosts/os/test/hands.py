"""hands.py X  a program of the owner's that types X and Enter into the screen by itself, the way an agent's would. It runs in
a container in the virtual machine, with its owner's screen."""
import array, os, socket, struct, sys, time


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


types(sys.argv[1])
