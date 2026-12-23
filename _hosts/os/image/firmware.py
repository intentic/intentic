#!/usr/bin/env python3
"""The firmware this kernel's drivers can ask for: firmware.py <modules dir> <all firmware> <out dir>

Drivers name their files, some by pattern. A name that is a link in the collection stays one, beside what it points at.
"""
import glob, os, pathlib, shutil, subprocess, sys

modules, every, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3])
found = [str(p) for p in modules.rglob("*.ko")]
names = set()


def place(name):
    """Puts one file in the image and answers its size. A link on the way to it, to a file or a folder, stays a link, so
    what several cards share is there once."""
    at = pathlib.Path()
    for i, part in enumerate(name.parts):
        at /= part
        if not (every / at).is_symlink():
            continue
        target = pathlib.Path(os.path.normpath(at.parent / os.readlink(every / at)))
        if target.is_absolute() or target.parts[0] == "..":
            break
        link = out / at
        link.parent.mkdir(parents=True, exist_ok=True)
        if not link.is_symlink():
            link.symlink_to(os.path.relpath(target, at.parent))
        return place(target.joinpath(*name.parts[i + 1 :]))
    to = out / name
    if to.exists():
        return 0
    to.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(every / name, to)
    return to.stat().st_size


for at in range(0, len(found), 100):
    said = subprocess.run(["modinfo", "-F", "firmware", *found[at : at + 100]], capture_output=True, text=True, check=True).stdout
    names.update(said.split())
size, missing = 0, 0
for name in sorted(names):
    matched = [pathlib.Path(f) for f in glob.glob(str(every / name))]
    missing += not matched
    files = [f for m in matched for f in ([m] if not m.is_dir() else [c for c in m.rglob("*") if not c.is_dir()])]
    for file in files:
        size += place(file.relative_to(every))
print(f"firmware: {len(names)} names, {size // 1000000} MB, {missing} not in the collection")
