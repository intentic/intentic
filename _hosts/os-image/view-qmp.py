#!/usr/bin/env python3
"""Drive the VM view.sh boots through QEMU's monitor (QMP): screenshots, typing, keys and clicks.

view.sh runs this inside its runner container, next to the QEMU it started, so the host needs no Python.

    view-qmp.py status                     running, paused, shutdown, ...
    view-qmp.py powerdown                  press the power button (the guest shuts down cleanly)
    view-qmp.py shot FILE                  the screen as a PNG, written by QEMU to FILE (a path in the container)
    view-qmp.py size                       the screen's width and height in pixels
    view-qmp.py type TEXT                  type TEXT; \\n is Enter, \\t is Tab, \\\\ is a backslash
    view-qmp.py key COMBO...               press each combo in turn: super-1, ctrl-alt-t, ret, esc, tab, f5
    view-qmp.py click X Y [BUTTON]         click at pixel X,Y (as in a shot); BUTTON is left, right or middle
    view-qmp.py move X Y                   move the pointer to pixel X,Y
"""
import json
import os
import socket
import struct
import sys
import time

SOCKET = os.environ.get("QMP_SOCKET", "/tmp/qmp.sock")
SIZE_SHOT = "/tmp/view-size.png"

# Names a person writes for keys, to QEMU's qcodes; anything else is passed through as a qcode as it is.
ALIASES = {
    "super": "meta_l", "win": "meta_l", "meta": "meta_l", "cmd": "meta_l",
    "control": "ctrl", "ctl": "ctrl", "enter": "ret", "return": "ret", "escape": "esc",
    "space": "spc", "del": "delete", "bksp": "backspace", "pageup": "pgup", "pagedown": "pgdn",
    "ins": "insert", "altgr": "alt_r",
}
# A US layout, which is what the image's sway session starts with.
PLAIN = {
    " ": "spc", "\n": "ret", "\t": "tab", "-": "minus", "=": "equal", "[": "bracket_left", "]": "bracket_right",
    ";": "semicolon", "'": "apostrophe", "`": "grave_accent", "\\": "backslash", ",": "comma", ".": "dot",
    "/": "slash",
}
SHIFTED = {
    "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
    "_": "minus", "+": "equal", "{": "bracket_left", "}": "bracket_right", ":": "semicolon", '"': "apostrophe",
    "~": "grave_accent", "|": "backslash", "<": "comma", ">": "dot", "?": "slash",
}


def die(message):
    print(f"view-qmp: {message}", file=sys.stderr)
    sys.exit(1)


class Monitor:
    def __init__(self, path):
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            sock.connect(path)
        except OSError as error:
            die(f"no QEMU monitor at {path} ({error}): is the VM up?")
        self.stream = sock.makefile("rwb")
        self._reply()  # the greeting
        self.run("qmp_capabilities")

    def _reply(self):
        while True:
            line = self.stream.readline()
            if not line:
                die("QEMU closed its monitor")
            message = json.loads(line)
            if "event" not in message:
                return message

    def run(self, command, **arguments):
        request = {"execute": command}
        if arguments:
            request["arguments"] = arguments
        self.stream.write(json.dumps(request).encode() + b"\n")
        self.stream.flush()
        reply = self._reply()
        if "error" in reply:
            die(f"{command}: {reply['error'].get('desc', reply['error'])}")
        return reply.get("return")


def qcode(name):
    name = name.lower()
    return ALIASES.get(name, name)


def press(monitor, codes, hold=60):
    keys = [{"type": "qcode", "data": code} for code in codes]
    monitor.run("send-key", keys=keys, **{"hold-time": hold})


def char_codes(char):
    if char.isascii() and char.isalpha():
        return ["shift", char.lower()] if char.isupper() else [char]
    if char.isascii() and char.isdigit():
        return [char]
    if char in PLAIN:
        return [PLAIN[char]]
    if char in SHIFTED:
        return ["shift", SHIFTED[char]]
    die(f"cannot type {char!r}: only US-layout ASCII is typed (send it with key instead)")


def unescape(text):
    out, i = [], 0
    while i < len(text):
        if text[i] == "\\" and i + 1 < len(text) and text[i + 1] in "nt\\":
            out.append({"n": "\n", "t": "\t", "\\": "\\"}[text[i + 1]])
            i += 2
        else:
            out.append(text[i])
            i += 1
    return "".join(out)


def screen_size(monitor):
    monitor.run("screendump", filename=SIZE_SHOT, format="png")
    with open(SIZE_SHOT, "rb") as png:
        header = png.read(24)
    width, height = struct.unpack(">II", header[16:24])
    return width, height


def pointer_to(monitor, x, y):
    width, height = screen_size(monitor)
    if not (0 <= x < width and 0 <= y < height):
        die(f"{x},{y} is off the {width}x{height} screen")
    # usb-tablet takes absolute positions on a 0..32767 scale, whatever the screen's size.
    events = [
        {"type": "abs", "data": {"axis": "x", "value": round(x * 32767 / max(width - 1, 1))}},
        {"type": "abs", "data": {"axis": "y", "value": round(y * 32767 / max(height - 1, 1))}},
    ]
    monitor.run("input-send-event", events=events)


def main(argv):
    if not argv or argv[0] in ("-h", "--help"):
        print((__doc__ or "").strip())
        return
    verb, args = argv[0], argv[1:]
    monitor = Monitor(SOCKET)
    if verb == "status":
        print(monitor.run("query-status")["status"])
    elif verb == "powerdown":
        monitor.run("system_powerdown")
    elif verb == "shot" and len(args) == 1:
        monitor.run("screendump", filename=args[0], format="png")
    elif verb == "size":
        print("%d %d" % screen_size(monitor))
    elif verb == "type" and len(args) == 1:
        for char in unescape(args[0]):
            press(monitor, char_codes(char), hold=30)
            time.sleep(0.02)
    elif verb == "key" and args:
        for combo in args:
            press(monitor, [qcode(part) for part in combo.split("-") if part])
            time.sleep(0.1)
    elif verb == "move" and len(args) == 2:
        pointer_to(monitor, int(args[0]), int(args[1]))
    elif verb == "click" and len(args) in (2, 3):
        button = args[2] if len(args) == 3 else "left"
        if button not in ("left", "right", "middle"):
            die(f"button is left, right or middle, not {button}")
        pointer_to(monitor, int(args[0]), int(args[1]))
        time.sleep(0.05)
        for down in (True, False):
            monitor.run("input-send-event", events=[{"type": "btn", "data": {"down": down, "button": button}}])
            time.sleep(0.05)
    else:
        die(f"unknown command: {' '.join(argv)} (see --help)")


if __name__ == "__main__":
    main(sys.argv[1:])
