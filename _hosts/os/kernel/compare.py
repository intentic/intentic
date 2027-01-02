#!/usr/bin/env python3
"""The drivers a big distribution's kernel has and ours does not: compare.py <our .config> <its config> <linux source> <left-out.txt>

On arm64, the rules in left-out.txt also apply alongside arm64-left-out.txt.
A driver nobody thought of is found out by somebody whose laptop has no sound. So each one is either in base.config or named
in left-out.txt with the reason, and the build stops (../build.sh) at one that is in neither. Only what somebody could have
chosen counts: an option with no words of its own follows from others.

It stops as well at a laptop's camera sensor that Intel's receiver waits for and nothing here drives: the other camera of that
laptop would never come (patches/06).
"""
import fnmatch, pathlib, re, sys

ours, theirs, source, left_out = map(pathlib.Path, sys.argv[1:5])


def chosen(config):
    return set(re.findall(r"^CONFIG_(\w+)=[ym]$", config.read_text(), re.M))


# Each option that can be chosen, and the file that offers it.
offered = {}
arm = "ARM64" in chosen(ours)
for top in ("arch/arm64" if arm else "arch/x86", "drivers", "sound"):
    for file in sorted((source / top).rglob("Kconfig*")):
        where, name = str(file.relative_to(source)), ""
        for line in file.read_text(errors="replace").splitlines():
            if head := re.match(r"\s*(?:menu)?config (\w+)\s*$", line):
                name = head[1]
            elif name and re.match(r'\s+(?:tristate|bool|prompt)\s+"', line):
                offered.setdefault(name, where)
            elif re.match(r"\S", line) and not line.startswith("#"):
                name = ""

# Keep the decisions about common hardware in one place. A rule unused here may still be needed on x86.
common = []
if arm:
    common = [line.split()[0] for line in (left_out.parent / "left-out.txt").read_text().splitlines()
              if line.strip() and not line.startswith("#")]
reasons = []
for number, line in enumerate(left_out.read_text().splitlines(), 1):
    if not line.strip() or line.startswith("#"):
        continue
    pattern, _, why = line.partition(" ")
    if not why.strip():
        sys.exit(f"{left_out}:{number}: no reason for {pattern}")
    reasons.append((pattern, number))

missing = sorted(((offered[name], name) for name in chosen(theirs) - chosen(ours) if name in offered))
used, undecided = set(), []
for where, name in missing:
    hits = [n for pattern, n in reasons if fnmatch.fnmatchcase(where if "/" in pattern else name, pattern)]
    used.update(hits)
    if not hits and not any(fnmatch.fnmatchcase(where if "/" in p else name, p) for p in common):
        undecided.append((where, name))
for pattern, number in reasons:
    if number not in used:
        print(f"{left_out.name}:{number}: {pattern} leaves nothing out any more")
for where, name in undecided:
    print(f"{where}: {name}: neither in {'arm64' if arm else 'base'}.config nor in {left_out.name}")
# The sensors the receiver has a line for, and the drivers that answer to those names.
sensors = source / "drivers/media/i2c"
driver = {file: option for option, file in re.findall(r"obj-\$\(CONFIG_(\w+)\)\s*\+=\s*(\w+)\.o", (sensors / "Makefile").read_text())}
driven = {name for file, option in driver.items() if option in chosen(ours) and (sensors / f"{file}.c").exists()
          for name in re.findall(r'"([A-Z]{3,4}[0-9A-F]{4})"', (sensors / f"{file}.c").read_text())}
waited = re.findall(r'IPU_SENSOR_CONFIG\("(\w+)"', (source / "drivers/media/pci/intel/ipu-bridge.c").read_text())
alone = [] if arm else [name for name in waited if name not in driven]
for name in alone:
    print(f"drivers/media/pci/intel/ipu-bridge.c: {name}: a camera sensor that is waited for and has no driver here")
print(f"drivers: {len(missing)} of a big distribution's are left out, {len(undecided)} of them by nobody's decision")
sys.exit(1 if undecided or alone or (not arm and not waited) else 0)
