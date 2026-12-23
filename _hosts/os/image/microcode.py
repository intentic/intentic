#!/usr/bin/env python3
"""Processor updates for the kernel image: microcode.py <GenuineIntel.bin> <amd-ucode dir> <out dir>

Intel's come as one list. Each entry goes into the file the kernel asks for, `intel-ucode/<family>-<model>-<stepping>`,
under every processor it names. Processors from before Haswell and the big server parts (10 MB of the 16) are left out:
those get theirs from their maker's firmware.
"""
import pathlib, shutil, struct, sys

SERVER = {0x6A, 0x6C, 0x8F, 0xAD, 0xAE, 0xAF, 0xCF, 0xDD}
data = pathlib.Path(sys.argv[1]).read_bytes()
out = pathlib.Path(sys.argv[3])
files, at = {}, 0
while at < len(data):
    head = struct.unpack_from("<12I", data, at)
    signature, body, total = head[3], head[7] or 2000, head[8] or 2048
    one, names = data[at : at + total], [signature]
    if total > body + 48:
        count = struct.unpack_from("<I", one, body + 48)[0]
        names += [struct.unpack_from("<I", one, body + 68 + 12 * i)[0] for i in range(count)]
    for s in names:
        family, model, step = (s >> 8) & 15, ((s >> 4) & 15) | ((s >> 12) & 0xF0), s & 15
        if family == 6 and model >= 0x3C and model not in SERVER:
            files.setdefault(f"{family:02x}-{model:02x}-{step:02x}", []).append(one)
    at += total
shutil.rmtree(out, ignore_errors=True)
(out / "intel-ucode").mkdir(parents=True)
for name, parts in files.items():
    (out / "intel-ucode" / name).write_bytes(b"".join(dict.fromkeys(parts)))
(out / "amd-ucode").mkdir()
for f in sorted(pathlib.Path(sys.argv[2]).glob("microcode_amd*.bin")):
    shutil.copyfile(f, out / "amd-ucode" / f.name)
print(len(files), "Intel processors,", sum(f.stat().st_size for f in out.rglob("*.bin")) + sum(f.stat().st_size for f in (out / "intel-ucode").iterdir()), "bytes")
