"""For tabs.py: a blue window titled "Takes" that is as large as it is told and, on SIGUSR1, makes itself 700 by 400 without being
told. GTK does nothing of the kind once its window stands in a tab, so this speaks Wayland by hand."""

import mmap
import os
import signal
import socket
import struct

wayland = socket.socket(socket.AF_UNIX)
wayland.connect(f"{os.environ['XDG_RUNTIME_DIR']}/{os.environ['WAYLAND_DISPLAY']}")
last = 1


def new():
    global last
    last += 1
    return last


def text(said):
    raw = said.encode() + b"\0"
    return struct.pack("<I", len(raw)) + raw + bytes(-len(raw) % 4)


def send(thing, request, body=b"", files=()):
    head = struct.pack("<IHH", thing, request, 8 + len(body))
    socket.send_fds(wayland, [head + body], files) if files else wayland.sendall(head + body)


def events():
    while head := wayland.recv(8, socket.MSG_WAITALL):
        thing, event, size = struct.unpack("<IHH", head)
        yield thing, event, wayland.recv(size - 8, socket.MSG_WAITALL) if size > 8 else b""


def draw(width, height):
    size = width * height * 4
    file = os.memfd_create("picture")
    os.ftruncate(file, size)
    mmap.mmap(file, size)[:] = b"\xff\0\0\xff" * (width * height)
    pool, picture = new(), new()
    send(memory, 0, struct.pack("<Ii", pool, size), [file])
    os.close(file)
    send(pool, 0, struct.pack("<IiiiiI", picture, 0, width, height, width * 4, 1))
    send(surface, 1, struct.pack("<Iii", picture, 0, 0))
    send(surface, 2, struct.pack("<iiii", 0, 0, width, height))
    send(surface, 6)


registry, listed, names = new(), new(), {}
send(1, 1, struct.pack("<I", registry))
send(1, 0, struct.pack("<I", listed))
for thing, event, body in events():
    if thing == listed:
        break
    if thing == registry:
        name, length = struct.unpack("<II", body[:8])
        names[body[8:7 + length].decode()] = name


def bind(interface):
    thing = new()
    send(registry, 0, struct.pack("<I", names[interface]) + text(interface) + struct.pack("<II", 1, thing))
    return thing


compositor, memory, shell = bind("wl_compositor"), bind("wl_shm"), bind("xdg_wm_base")
surface, inside, window = new(), new(), new()
send(compositor, 0, struct.pack("<I", surface))
send(shell, 2, struct.pack("<II", inside, surface))
send(inside, 1, struct.pack("<I", window))
send(window, 2, text("Takes"))
send(surface, 6)
signal.signal(signal.SIGUSR1, lambda *_: draw(700, 400))
told = (0, 0)
for thing, event, body in events():
    if (thing, event) == (shell, 0):
        send(shell, 3, body)
    if (thing, event) == (window, 0):
        told = struct.unpack("<ii", body[:8])
    if (thing, event) == (inside, 0):
        send(inside, 4, body)
        draw(*(told if all(told) else (900, 600)))
