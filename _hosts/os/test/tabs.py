"""nix-build nix -A tabTest. Exercise the native tab placement from shell/programs.rs on a headless output."""

import json
import os
from pathlib import Path
import signal
import struct
import subprocess
import time
import zlib


def until(read):
    end = time.monotonic() + 15
    while time.monotonic() < end:
        if result := read():
            return result
        time.sleep(0.05)
    raise AssertionError(f"Timed out waiting for {read.__name__}")


def windows():
    def within(node):
        yield node
        for child in node["nodes"] + node["floating_nodes"]:
            yield from within(child)

    return list(within(json.loads(subprocess.check_output(["swaymsg", "-r", "-t", "get_tree"]))))


def window(title):
    return next((w for w in windows() if w["name"] == title), None)


def command(steps):
    subprocess.run(["swaymsg", "-q", steps], check=True)


def check_box(x, width, top=80, title="Wide", surface=None):
    expected = dict(x=x, y=top, width=width, height=1080 - top)
    left, y, w, h = surface or (x, top, width, 1080 - top)

    def contained():
        # The container can have the right size while the client's surface still covers the next pane.
        screen = subprocess.check_output(["grim", "-t", "ppm", "-"])
        header, size, maximum, pixels = screen.split(b"\n", 3)
        assert (header, size, maximum) == (b"P6", b"1920 1080", b"255")
        blue = b"\x00\x00\xff"
        row = blue * w
        first = 3 * (1920 * y + left)
        last = first + 3 * 1920 * (h - 1)
        return pixels.startswith(row, first) and pixels.startswith(row, last) and pixels.count(blue) == w * h

    try:
        until(contained)
    except AssertionError as error:
        raise AssertionError(f"Expected blue pixels in {surface or expected}, Sway reports {window(title)['rect']}") from error
    assert window(title)["rect"] == expected


def check_picture(title, width, height):
    """What the app shows in the window's place while a menu hangs over it (shell/picture.rs)."""
    one = window(title)["foreign_toplevel_identifier"]
    seen = None

    def whole():
        nonlocal seen
        header, size, maximum, pixels = subprocess.check_output(["grim", "-t", "ppm", "-T", one, "-"]).split(b"\n", 3)
        assert (header, maximum) == (b"P6", b"255")
        blue = pixels.count(b"\x00\x00\xff")
        seen = f"{size.decode()} pixels, {blue} of them the window's"
        return size == f"{width} {height}".encode() and blue == width * height

    try:
        until(whole)
    except AssertionError as error:
        raise AssertionError(f"Expected a picture of {title} alone, {width} {height}, and got {seen}") from error


def check_pictures_at_once(title):
    """The app asks for a window's picture twice as a menu opens, and a window that stands still draws nothing for the second."""
    one = window(title)["foreign_toplevel_identifier"]
    asked = [subprocess.Popen(["grim", "-t", "ppm", "-T", one, "-"], stdout=subprocess.DEVNULL) for _ in range(4)]
    end = time.monotonic() + 10
    while time.monotonic() < end and any(each.poll() is None for each in asked):
        time.sleep(0.05)
    had = [each.poll() for each in asked]
    for each in asked:
        each.kill()
    assert had == [0] * 4, f"Expected four pictures of {title} asked for at once, and got {had}"


def check_corner(title, width, height, corner):
    """A dialog is drawn over the window it is of (shell/picture.rs), whose picture is seen where the dialog leaves it free."""
    one = window(title)["foreign_toplevel_identifier"]
    seen = None

    def open_there():
        nonlocal seen
        png = subprocess.check_output(["grim", "-t", "png", "-l", "0", "-T", one, "-"])
        *size, _depth, kind = struct.unpack(">IIBB", png[16:26])
        packed, at = b"", 8
        while at < len(png):
            length, chunk = struct.unpack(">I4s", png[at:at + 8])
            packed += png[at + 8:at + 8 + length] if chunk == b"IDAT" else b""
            at += length + 12
        # Not packed, each row is as it is, after a byte that says so.
        pixels, row = zlib.decompress(packed), size[0] * 4 + 1
        at = [pixels[y * row + x * 4 + 1:][:4] for x, y in [(0, 0), (corner - 1, corner - 1), (corner, corner)]] if kind == 6 else None
        seen = f"{size} pixels of kind {kind}, {at} at its corner"
        return size == [width, height] and at == [bytes(4), bytes(4), b"\x00\xff\x00\xff"]

    try:
        until(open_there)
    except AssertionError as error:
        raise AssertionError(f"Expected {title} to be seen through at its corner, and got {seen}") from error


def check_above(title, x, y, colour, others=()):
    """The dialogs in sight are said the lowest first, by which their pictures are laid over one another (shell/picture.rs)."""

    def above():
        names = [w["name"] for w in windows() if w.get("visible") and w["name"] in (title, *others)]
        pixel = subprocess.check_output(["grim", "-t", "ppm", "-g", f"{x},{y} 1x1", "-"])[-3:]
        return names == [*others, title] and pixel == colour

    try:
        until(above)
    except AssertionError as error:
        raise AssertionError(f"Expected {title} to be seen at {x}, {y}, and to be said after {others}") from error


def check_frame(title, x, y, width, height, room):
    """What shell/programs.rs `Rect::of` and shell/picture.rs `room_in` take the size of a window in a frame from."""

    def framed():
        one = window(title)
        rect, bar, inside = one["rect"], one["deco_rect"]["height"], one["window_rect"]
        return bar and (rect["x"], rect["y"] - bar, rect["width"], rect["height"] + bar,
                        inside["width"], inside["height"] + bar) == (x, y, width, height, *room)

    try:
        until(framed)
    except AssertionError as error:
        raise AssertionError(f"Expected {title} in a frame at {x}, {y}, {width} by {height}: {window(title)}") from error


def click(x, title, y=350):
    # Aim at pixel centres. Sway converts these coordinates to single-precision fractions of the output.
    command(f"seat seat0 cursor set {x + 0.5} {y + 0.5}; seat seat0 cursor press button1; seat seat0 cursor release button1")
    assert window(title)["focused"], f"Expected a click at {x} to focus {title}"


RED, BLUE = b"\x80\x00\x00", b"\x00\x00\xff"
MENU = 300, 300, 100, 100  # wide.c has it on the browser's page


def check_holes(wide, dialog):
    """What hangs from a strip is seen over the windows that float there, which are where they were and whole again after it."""
    x, y, width, height = MENU
    over = f"intentic_holes {x} {y} {width} {height}"
    command(f'[con_id={wide}] move container to workspace "1", resize set 1920 px 1000 px, move absolute position 0 px 80 px')
    check_box(0, 1920)

    def seen():
        """How many pixels of the window's room are the menu's, and how many are neither its nor the window's."""
        pixels = subprocess.check_output(["grim", "-t", "ppm", "-g", "0,80 1920x1000", "-"])[-3 * 1920 * 1000:]
        red = pixels.count(RED)
        return red, 1920 * 1000 - red - pixels.count(BLUE)

    # Never anything else, however soon one looks.
    for _ in range(10):
        command(over)
        assert seen() == (width * height, 0)
        command("intentic_holes")
        assert seen() == (0, 0)
    # Two menus, one of them past the window and the screen, in place of the one before.
    command(f"{over}; intentic_holes 1900 20 60 100 {x} {y} {width // 2} {height}")
    assert seen() == (width * height // 2, 20 * 40)
    assert json.loads(subprocess.run(["swaymsg", "-r", "intentic_holes 1 2 3"], stdout=subprocess.PIPE).stdout)[0]["success"] is False
    # A press there is the menu's, though the pointer has not moved since, and one beside it is the window's as ever.
    command("intentic_holes")
    click(x + 10, "Wide", y=y + 10)
    command(over)
    click(x + 10, "Browser", y=y + 10)
    click(x - 1, "Wide", y=y + 10)
    click(x + width, "Wide", y=y + 10)
    click(x + width - 1, "Browser", y=y + 10)
    # All that floats has the hole, and what fills the screen has none.
    command(f'[con_id={dialog}] move container to workspace "1", move absolute position 250 px 250 px')
    check_above("Dialog", x - 10, y + 10, b"\x00\xff\x00")
    check_above("Dialog", x + 10, y + 10, RED)
    command(f'[con_id={dialog}] move container to workspace "99:Out of sight"; [con_id={wide}] fullscreen enable')
    check_box(0, 1920, top=0)
    command(f"[con_id={wide}] fullscreen disable")
    until(lambda: seen() == (width * height, 0))
    command("intentic_holes")
    command(f'[con_id={wide}] move container to workspace "99:Out of sight"')


def check_grown(client, small):
    """A window of one size makes itself larger: its tab stays as it is, and the shell hears of it (programs.rs `took_size`)."""
    command(f'[con_id={small}] unmark intentic-small-{small}, mark --add intentic-tab-{small}-fixed')
    said = Path("said")
    with said.open("w") as out, subprocess.Popen(["swaymsg", "-m", "-r", "-t", "subscribe", '["window"]'], stdout=out) as swaymsg:
        try:
            def is_heard():
                command(f"[con_id={small}] mark --add heard, unmark heard")
                return said.read_text()

            until(is_heard)
            client.send_signal(signal.SIGUSR1)

            def taken():
                events = [json.loads(line) for line in said.read_text().splitlines() if line.endswith("}")]
                return next((event["container"] for event in events if event["change"] == "size"), None)

            own = until(taken)
        finally:
            swaymsg.terminate()
    size = [(own[of]["width"], own[of]["height"]) for of in ("geometry", "window_rect")]
    assert own["id"] == small and size == [(500, 300), (400, 200)], f"Expected Small to have taken 500 by 300, and got {own}"
    command(f'[con_id={small}] move container to workspace "99:Out of sight"')


def check_taken():
    """A window that can have any size makes itself smaller: it is told once more to fill its tab."""
    with subprocess.Popen(["python3", "takes.py"]) as client:
        try:
            takes = until(lambda: window("Takes"))["id"]
            command(f'[con_id={takes}] mark --add intentic-tab-{takes}, border none, floating enable, move container to workspace "1", '
                    "resize set 1920 px 1000 px, move absolute position 0 px 80 px")
            check_box(0, 1920, title="Takes")
            client.send_signal(signal.SIGUSR1)
            time.sleep(0.5)
            check_box(0, 1920, title="Takes")
        finally:
            client.terminate()


def check(client):
    until(lambda: window("Browser"))
    wide = until(lambda: window("Wide"))
    number = wide["id"]
    target = f"[con_id={number}]"
    setup = (f"mark --add intentic-tab-{number}, border none, "
             'floating enable, sticky disable, move container to workspace "1", ')
    # Single, two, three, drag the divider, move to the middle, then unsplit.
    for x, width in [(0, 1920), (0, 956), (0, 635), (0, 320), (643, 634), (0, 1920)]:
        command(f"{target} {setup}resize set {width} px 1000 px, move absolute position {x} px 80 px")
        setup = ""
        check_box(x, width)
        if width == 635:
            click(634, "Wide")
            click(635, "Browser")
            click(634, "Wide")
            click(643, "Browser")
            command(f"{target} fullscreen enable")
            check_box(0, 1920, top=0)
            command(f"{target} fullscreen disable")
            check_box(x, width)

    # A separate dialog keeps its own minimum, even when placed by the same shell.
    dialog = f"intentic-over-{number}-1"
    command(f"{target} mark --replace {dialog}, resize set 635 px 1000 px, move absolute position 0 px 80 px")
    check_box(0, 940)
    # Once that dialog has a tab of its own, it must stay in the pane even if it is already floating.
    command(f"{target} unmark {dialog}, mark --add intentic-tab-{number}-fixed, border none, "
            "floating enable, sticky disable, move container to workspace 1, "
            "resize set 320 px 1000 px, move absolute position 0 px 80 px")
    check_box(0, 320)

    # A smaller surface stays in the middle even though Sway reports the full pane to the shell.
    small = until(lambda: window("Small"))["id"]
    command(f'{target} move container to workspace "99:Out of sight"; '
            f'[con_id={small}] mark --add intentic-tab-{small}, border none, floating enable, '
            'move container to workspace "1", resize set 635 px 1000 px, move absolute position 0 px 80 px')
    check_box(0, 635, title="Small", surface=(117, 480, 400, 200))

    # The picture of a window is that window, as large as its tab, without the shadow it draws around itself.
    shadowed = until(lambda: window("Shadowed"))["id"]
    command(f'[con_id={small}] move container to workspace "99:Out of sight"; '
            f'[con_id={shadowed}] mark --add intentic-tab-{shadowed}, border none, floating enable, '
            'move container to workspace "1", resize set 1920 px 1000 px, move absolute position 0 px 80 px')
    check_box(0, 1920, title="Shadowed")
    check_picture("Shadowed", 1920, 1000)
    check_pictures_at_once("Shadowed")
    # Another size, and out of sight, as it is by the time the menu is up.
    command(f"[con_id={shadowed}] resize set 635 px 960 px, move absolute position 0 px 120 px")
    check_box(0, 635, top=120, title="Shadowed")
    command(f'[con_id={shadowed}] move container to workspace "99:Out of sight"')
    check_picture("Shadowed", 635, 960)
    # In the frame of an ordinary sandbox's (sandbox-windows.conf), it is told its size with that and the title.
    command(f'[con_id={shadowed}] border normal 3, move container to workspace "1", '
            "resize set 1920 px 1000 px, move absolute position 0 px 80 px")
    check_frame("Shadowed", 0, 80, 1920, 1000, room=(1914, 997))
    bar = window("Shadowed")["deco_rect"]["height"]
    check_picture("Shadowed", 1914, 997 - bar)
    # A dialog of it is a window of its own, and stays over it whichever of them is pressed.
    dialog = until(lambda: window("Dialog"))["id"]
    command(f'[con_id={shadowed}] border none, resize set 1920 px 1000 px, move absolute position 0 px 80 px; '
            f'[con_id={dialog}] mark --add intentic-over-{dialog}-{shadowed}, floating enable, border pixel 1, '
            'move container to workspace "1", move absolute position 809 px 499 px')
    check_above("Dialog", 960, 580, b"\x00\xff\x00")
    check_corner("Dialog", 300, 160, corner=20)
    check_picture("Shadowed", 1920, 1000)
    click(100, "Shadowed")
    check_above("Dialog", 960, 580, b"\x00\xff\x00")
    click(960, "Dialog", y=580)
    # Two of them are as they were moved there last, which nobody typed in since.
    command(f'[con_id={small}] mark --replace intentic-over-{small}-{shadowed}, move container to workspace "1", '
            "resize set 400 px 200 px, move absolute position 900 px 500 px")
    check_above("Small", 960, 580, b"\x00\x00\xff", others=["Dialog"])
    command(f'[con_id={dialog}] move container to workspace "99:Out of sight"')
    command(f'[con_id={dialog}] move container to workspace "1", move absolute position 809 px 499 px')
    check_above("Dialog", 960, 580, b"\x00\xff\x00", others=["Small"])
    click(100, "Shadowed")
    check_above("Dialog", 960, 580, b"\x00\xff\x00", others=["Small"])
    command(f'[con_id={small}] mark --replace intentic-tab-{small}, move container to workspace "99:Out of sight"')
    command(f'[con_id={dialog}] move container to workspace "99:Out of sight"')
    command(f'[con_id={shadowed}] move container to workspace "99:Out of sight"')
    check_holes(number, dialog)
    command(f'[con_id={small}] move container to workspace "1"')

    # The small window of a video stays above a tab that comes after it, and above one that is pressed.
    command(f"[con_id={small}] unmark intentic-tab-{small}, mark --add intentic-small-{small}, "
            "resize set 400 px 200 px, move absolute position 1504 px 864 px")
    command(f'{target} move container to workspace "1", resize set 1920 px 1000 px, move absolute position 0 px 80 px')
    check_box(0, 1920)
    click(1700, "Small", y=960)
    click(100, "Wide")
    click(1700, "Small", y=960)
    check_grown(client, small)
    command(f'{target} move container to workspace "99:Out of sight"')
    check_taken()


runtime = Path.cwd()
os.environ.update(WLR_BACKENDS="headless", WLR_RENDERER="pixman", GDK_BACKEND="wayland",
                  XDG_RUNTIME_DIR=str(runtime), SWAYSOCK=str(runtime / "sway.sock"), HOME=str(runtime))
config = runtime / "sway.conf"
config.write_text("""output * mode 1920x1080
swaybg_command -
default_border none
default_floating_border none
xwayland disable
focus_follows_mouse no
assign [title="^(Wide|Small|Shadowed|Dialog|Takes)$"] workspace "99:Out of sight"
""")
with subprocess.Popen(["sway", "-c", config]) as sway:
    try:
        until(lambda: (runtime / "wayland-1").is_socket() and (runtime / "sway.sock").is_socket())
        os.environ["WAYLAND_DISPLAY"] = "wayland-1"
        with subprocess.Popen(["./wide"]) as client:
            try:
                check(client)
                command("output * max_render_time auto")  # ours too, and in the image's sway.conf
            finally:
                client.terminate()
    finally:
        sway.terminate()
