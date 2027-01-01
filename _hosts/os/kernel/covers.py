#!/usr/bin/env python3
"""Which of a PC's devices a kernel has a driver for: covers.py <modules folder> [<another kernel's>] < list

Before a PC gets this system, or to look over a shelf of them. The list has one device a line: its name, a tab, and what it says
of itself, as Linux writes it (`cat /sys/bus/*/devices/*/modalias`) or as Windows does, every id after another tab:
  Get-PnpDevice -PresentOnly | % { ($_.FriendlyName, $_.HardwareID, $_.CompatibleID | % { $_ }) -join "`t" }
With a second kernel, a device that only that one has a driver for is a gap, and one neither has is nobody's.
"""
import collections, fnmatch, pathlib, re, sys


class Drivers:
    """A kernel's modules by what they are for. Most names are exact up to the first star, which is what they are found by."""

    def __init__(self, folder):
        self.by_start, self.lengths = collections.defaultdict(list), set()
        for line in (folder / "modules.alias").read_text().splitlines():
            if line.startswith("alias "):
                _, pattern, module = line.split()
                self.add(pattern, module)
        built_in = folder / "modules.builtin.modinfo"
        for entry in built_in.read_bytes().split(b"\0") if built_in.exists() else []:
            if found := re.match(rb"([^.]+)\.alias=(.+)", entry):
                self.add(found[2].decode(), found[1].decode())

    def add(self, pattern, module):
        start = re.split(r"[*?\[]", pattern, maxsplit=1)[0]
        self.by_start[start].append((pattern, module))
        self.lengths.add(len(start))

    def of(self, device):
        found = (entry for n in self.lengths for entry in self.by_start.get(device[:n], []))
        return sorted({module for pattern, module in found if fnmatch.fnmatchcase(device, pattern)})


def linux_name(ids):
    """What Linux calls a device that Windows lists under these ids."""
    joined = "\n".join(ids).upper()
    part = lambda pattern, other: found[1] if (found := re.search(pattern, joined)) else other
    if joined.startswith("PCI\\"):
        system = part(r"SUBSYS_(\w{8})", "0" * 8)
        kind = part(r"CC_(\w{6})", "") or part(r"CC_(\w{4})", "0000") + "00"
        return (f"pci:v0000{part(r'VEN_(.{4})', '')}d0000{part(r'DEV_(.{4})', '')}sv0000{system[4:]}sd0000{system[:4]}"
                f"bc{kind[:2]}sc{kind[2:4]}i{kind[4:]}")
    if joined.startswith("USB\\"):
        # A device of several parts is a line of its own, and so is each part. Only a part has a driver.
        kind = part(r"CLASS_(\w\w)", "00") , part(r"SUBCLASS_(\w\w)", "00"), part(r"PROT_(\w\w)", "00")
        return (f"usb:v{part(r'VID_(.{4})', '0000')}p{part(r'PID_(.{4})', '0000')}d{part(r'REV_(.{4})', '0000')}"
                f"dc00dsc00dp00ic{kind[0]}isc{kind[1]}ip{kind[2]}in{part(r'MI_(..)', '00')}")
    if joined.startswith("HDAUDIO\\"):
        return f"hdaudio:v{part(r'VEN_(.{4})', '')}{part(r'DEV_(.{4})', '')}r{part(r'REV_(.{4})', '0').rjust(8, '0')}a01"
    if joined.startswith("ACPI\\"):
        named = [found[1] + found[2] for id in ids if (found := re.match(r"ACPI\\VEN_(\w+)&DEV_(\w+)$", id.upper()))]
        named += [found[1] for id in ids if (found := re.match(r"(?:ACPI\\|\*)(\w{7,8})$", id.upper()))]
        return "acpi:" + ":".join(dict.fromkeys(named)) + ":"
    return ""


if __name__ == "__main__":
    kernels = [Drivers(pathlib.Path(folder)) for folder in sys.argv[1:3]]
    counts = collections.Counter()
    for line in sys.stdin:
        name, *ids = line.rstrip("\n").split("\t")
        device = ids[0] if len(ids) == 1 and ":" in ids[0] else linux_name(ids)
        if not device:
            continue
        ours, theirs = [kernel.of(device) for kernel in kernels] + [[]] * (2 - len(kernels))
        verdict = "driver" if ours else "GAP" if theirs else "none"
        counts[verdict] += 1
        print(f"{verdict}\t{name}\t{device}\t{' '.join(ours or theirs)}")
    print(", ".join(f"{count} {verdict}" for verdict, count in counts.most_common()), file=sys.stderr)
