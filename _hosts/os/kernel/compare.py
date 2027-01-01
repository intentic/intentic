#!/usr/bin/env python3
"""The drivers a big distribution's kernel has and ours does not: compare.py <our .config> <its config> <linux source> <left-out.txt>

A driver nobody thought of is found out by somebody whose laptop has no sound. So each one is either in base.config or named
in left-out.txt with the reason, and the build stops (../build.sh) at one that is in neither. Only what somebody could have
chosen counts: an option with no words of its own follows from others.
"""
import fnmatch, pathlib, re, sys

ours, theirs, source, left_out = map(pathlib.Path, sys.argv[1:5])


def chosen(config):
    return set(re.findall(r"^CONFIG_(\w+)=[ym]$", config.read_text(), re.M))


# Each option that can be chosen, and the file that offers it.
offered = {}
for top in ("arch/x86", "drivers", "sound"):
    for file in sorted((source / top).rglob("Kconfig*")):
        where, name = str(file.relative_to(source)), ""
        for line in file.read_text(errors="replace").splitlines():
            if head := re.match(r"\s*(?:menu)?config (\w+)\s*$", line):
                name = head[1]
            elif name and re.match(r'\s+(?:tristate|bool|prompt)\s+"', line):
                offered.setdefault(name, where)
            elif re.match(r"\S", line) and not line.startswith("#"):
                name = ""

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
    if not hits:
        undecided.append((where, name))
for pattern, number in reasons:
    if number not in used:
        print(f"{left_out.name}:{number}: {pattern} leaves nothing out any more")
for where, name in undecided:
    print(f"{where}: {name}: neither in base.config nor in {left_out.name}")
print(f"drivers: {len(missing)} of a big distribution's are left out, {len(undecided)} of them by nobody's decision")
sys.exit(1 if undecided else 0)
