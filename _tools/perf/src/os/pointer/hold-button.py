"""A mouse of its own that holds its left button down for half a second, as a person does in the middle of a drag.

Made with the kernel's uinput, so a desktop takes it for a mouse that was plugged in. Needs write access to /dev/uinput.
"""
import fcntl
import os
import struct
import sys
import time

EV_SYN, EV_KEY, EV_REL = 0, 1, 2
BTN_LEFT = 0x110
UI_SET_EVBIT, UI_SET_KEYBIT, UI_SET_RELBIT = 0x40045564, 0x40045565, 0x40045566
UI_DEV_SETUP, UI_DEV_CREATE = 0x405C5503, 0x5501
HOLD_S = float(sys.argv[1]) if len(sys.argv) > 1 else 0.5


def main() -> None:
    mouse = os.open("/dev/uinput", os.O_WRONLY)
    for bit in (EV_KEY, EV_REL):
        fcntl.ioctl(mouse, UI_SET_EVBIT, bit)
    fcntl.ioctl(mouse, UI_SET_KEYBIT, BTN_LEFT)
    for axis in (0, 1):
        fcntl.ioctl(mouse, UI_SET_RELBIT, axis)
    fcntl.ioctl(mouse, UI_DEV_SETUP, struct.pack("HHHH80sI", 3, 1, 1, 1, b"pointer benchmark", 0))
    fcntl.ioctl(mouse, UI_DEV_CREATE)
    # A desktop takes a moment to find a new mouse.
    time.sleep(0.7)

    def say(kind: int, code: int, value: int) -> None:
        os.write(mouse, struct.pack("qqHHi", 0, 0, kind, code, value))

    def button(down: int) -> None:
        say(EV_KEY, BTN_LEFT, down)
        say(EV_SYN, 0, 0)

    button(1)
    time.sleep(0.05)
    print("down", flush=True)
    time.sleep(HOLD_S)
    button(0)
    time.sleep(0.05)
    os.close(mouse)


main()
