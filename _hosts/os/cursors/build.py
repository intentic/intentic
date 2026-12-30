"""Build the desktop's Xcursor themes from the 32-unit drawings in each SVG sheet."""

import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from tempfile import TemporaryDirectory

# The names of the Wayland shapes, and the same shapes under the names GTK and older clients use.
ALIASES = {
    "default": "left_ptr arrow top_left_arrow",
    "pointer": "hand1 hand2 hand pointing_hand link",
    "text": "xterm ibeam",
    "vertical-text": "vertical_text",
    "progress": "left_ptr_watch half-busy",
    "wait": "watch clock",
    "grab": "openhand open_hand",
    "grabbing": "closedhand closed_hand",
    "move": "all-scroll fleur dnd-move size_all",
    "copy": "dnd-copy",
    "not-allowed": "forbidden crossed_circle no-drop circle dnd-none",
    "help": "question_arrow whats_this",
    "alias": "dnd-link",
    "col-resize": "split_h",
    "row-resize": "split_v",
    "ew-resize": "e-resize w-resize left_side right_side sb_h_double_arrow h_double_arrow size_hor",
    "ns-resize": "n-resize s-resize top_side bottom_side sb_v_double_arrow v_double_arrow size_ver",
    "nesw-resize": "ne-resize sw-resize top_right_corner bottom_left_corner fd_double_arrow size_bdiag",
    "nwse-resize": "nw-resize se-resize top_left_corner bottom_right_corner bd_double_arrow size_fdiag",
    "crosshair": "cross tcross cross_reverse diamond_cross plus",
    "cell": "",
    "zoom-in": "zoom_in",
    "zoom-out": "zoom_out",
    "context-menu": "context_menu",
}
# 32 pixels at each scale the display settings offer (SCALES in _editor/desktop-app/src/device/intenticOs/displayCard.ts),
# and at 75% and 300%. A scale with no size of its own gets the nearest one unscaled, so the pointer changes size with it.
SIZES = (24, 32, 40, 48, 56, 64, 96)
SVG = "{http://www.w3.org/2000/svg}"
ET.register_namespace("", SVG[1:-1])


def compile_cursor(sheet, group, target, scratch):
    # The outer translation places the drawing on its sheet. Its own origin and hotspot stay fixed
    # even when the status badge turns, or when the output scale changes.
    group.attrib.pop("transform")
    x, y = map(float, group.attrib["data-hotspot"].split())
    assert 0 <= x < 32 and 0 <= y < 32
    svg = ET.Element(sheet.tag, {**sheet.attrib, "viewBox": "0 0 32 32", "width": "32", "height": "32"})
    svg.extend([sheet.find(SVG + "defs"), group])
    spin = group.find(".//*[@data-spin]")
    frames = 12 if spin is not None else 1
    lines = []
    for size in SIZES:
        for i in range(frames):
            if spin is not None:
                spin.set("transform", f"rotate({30 * i} {spin.attrib['data-spin']})")
            png = scratch / f"{size}-{i}.png"
            subprocess.run(["resvg", "--resources-dir", scratch, "--width", str(size), "-", png], input=ET.tostring(svg), check=True)
            lines.append(f"{size} {int(x * size / 32)} {int(y * size / 32)} {png} {90 if frames > 1 else 0}\n")
    subprocess.run(["xcursorgen", "-", target], input="".join(lines), text=True, check=True)


def build(source, root):
    theme = root / f"Intentic-{source.stem}"
    cursors = theme / "cursors"
    cursors.mkdir(parents=True)
    (theme / "index.theme").write_text(f"[Icon Theme]\nName=Intentic {source.stem}\nInherits=Adwaita\n")
    sheet = ET.parse(source).getroot()
    drawings = sheet.findall(SVG + "g")
    assert sorted(group.attrib["id"] for group in drawings) == sorted(ALIASES)
    with TemporaryDirectory() as temp:
        for group in drawings:
            name = group.attrib["id"]
            compile_cursor(sheet, group, cursors / name, Path(temp))
            for alias in ALIASES[name].split():
                (cursors / alias).symlink_to(name)


if __name__ == "__main__":
    for family in ("Petal", "Beacon"):
        build(Path(__file__).with_name(f"{family}.svg"), Path(sys.argv[1]))

