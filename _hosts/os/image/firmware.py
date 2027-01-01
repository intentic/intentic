#!/usr/bin/env python3
"""The firmware this kernel's drivers can ask for: firmware.py <modules dir> <all firmware> <out dir> [<left out>]

All the firmware there is comes in several folders, with a colon between them.

What is left out is an expression for the names' beginnings: with NVIDIA's own driver in the image, nouveau is never asked to
drive a card that needs a hundred megabytes of it. Drivers name their files, some by pattern, and Bluetooth's put many
together from what the chip says it is, and sound's and a camera's from what the laptop has: those are under BUILT. A name that is a link in the collection stays one, beside
what it points at.
"""
import glob, os, pathlib, re, shutil, subprocess, sys

modules, folders, out = pathlib.Path(sys.argv[1]), [pathlib.Path(p) for p in sys.argv[2].split(":")], pathlib.Path(sys.argv[3])
found = [str(p) for p in modules.rglob("*.ko")]
without = re.compile(sys.argv[4]) if len(sys.argv) > 4 else None
names = set()
# By the driver that asks for them.
BUILT = {
    "btintel": ["intel/ibt-*.sfi", "intel/ibt-*.ddc", "intel/ibt-hw-*.bseq"],
    "btusb": ["qca/rampatch_usb_*.bin", "qca/nvm_usb_*.bin"],
    "btbcm": ["brcm/BCM*.hcd"],
    "btmtk": ["mediatek/BT_RAM_CODE_*.bin"],
    # Without its own a laptop of Intel's or AMD's has no sound at all (../kernel/base.config). Of Intel's, the .ldc files only
    # make a log of the chip's readable.
    "snd-sof-intel-hda-common": ["intel/sof/**/*.ri", "intel/sof-ipc4/**/*.ri", "intel/sof-ipc4-lib/**/*.bin", "intel/sof*tplg/**/*.tplg"],
    "snd-sof-amd-acp": ["amd/sof", "amd/sof-tplg"],
    # How loud a laptop's amplifiers may play, by the laptop.
    "snd-hda-scodec-tas2781": ["TAS2XXX*.bin", "TIAS*.bin", "TXNW*.bin", "INT8866*.bin"],
    "snd-soc-tas2783-sdw": ["[0-9A-F]" * 4 + "-*.bin", "tas2783-*.bin"],
    "snd-hda-scodec-cs35l56": ["cirrus/cs35l57-*", "cirrus/cs35l63-*"],
    "snd-hda-scodec-aw88399": ["awinic/aw88399_acf*.bin"],
    "snd-soc-rt1320-sdw": ["realtek/rt13*/*"],
    "snd-soc-sdca": ["sdca"],
    # A laptop's own camera: the processor's receiver, and the chip beside the sensor that some have.
    "intel-ipu6": ["intel/ipu/ipu6*_fw.bin"],
    "intel-ipu7": ["intel/ipu/ipu7*_fw.bin", "intel/ipu/ipu8_fw.bin"],
    "mei-vsc-hw": ["intel/vsc/ivsc_*.bin"],
}


def place(every, name):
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
        return place(every, target.joinpath(*name.parts[i + 1 :]))
    to = out / name
    if to.exists():
        return 0
    to.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(every / name, to)
    return to.stat().st_size


for at in range(0, len(found), 100):
    said = subprocess.run(["modinfo", "-F", "firmware", *found[at : at + 100]], capture_output=True, text=True, check=True).stdout
    names.update(n for n in said.split() if not (without and without.match(n)))
for module in modules.rglob("*.ko"):
    names.update(BUILT.get(module.stem, []))
size, missing = 0, 0
for name in sorted(names):
    matched = [(every, pathlib.Path(f)) for every in folders for f in glob.glob(str(every / name), recursive=True)]
    missing += not matched
    for every, m in matched:
        for file in [m] if not m.is_dir() else [c for c in m.rglob("*") if not c.is_dir()]:
            size += place(every, file.relative_to(every))
print(f"firmware: {len(names)} names, {size // 1000000} MB, {missing} not in the collection")
