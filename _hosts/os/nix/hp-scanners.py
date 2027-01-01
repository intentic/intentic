"""HPLIP's list of printers (`models.dat`), cut down to those its scanner driver works with by itself: the list goes to the
second file, and their USB ids to standard output, `03f0:7a11` a line."""
import re, sys

SCAN_NEEDS_A_CLOSED_PROGRAM = 64

listed, kept = sys.argv[1:]
ids = set()
with open(listed, encoding="utf-8", errors="replace") as f, open(kept, "w", encoding="utf-8") as out:
    for model in re.split(r"^(?=\[)", f.read(), flags=re.M):
        says = dict(line.split("=", 1) for line in model.splitlines() if "=" in line)
        if int(says.get("scan-type", 0)) <= 0 or int(says.get("plugin-reason", 0)) & SCAN_NEEDS_A_CLOSED_PROGRAM:
            continue
        out.write(model)
        vendor, product = (says.get(key, "0").strip().lower().rjust(4, "0") for key in ("usb-vid", "usb-pid"))
        if product != "0000":
            ids.add(f"{vendor}:{product}")
print("\n".join(sorted(ids)))
