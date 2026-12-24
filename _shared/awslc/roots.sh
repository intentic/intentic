#!/usr/bin/env bash
# Writes shim/roots.c, the root certificates every program trusts, from the pinned `webpki-roots` crate: the list the
# Rust parts of this repository compile in, which its authors make from Mozilla's.
#   _shared/awslc/roots.sh            write it
#   _shared/awslc/roots.sh --check    say whether it is what the pin gives, and change nothing
# To move to a newer list, change the two pins to what the Cargo.lock files hold and run it.
set -euo pipefail
WEBPKI_ROOTS_VERSION=1.0.12
WEBPKI_ROOTS_SHA256=7265c9301c16a8711c992c2d8da90ee77ef54b1ed51482d6dfeb00dc756b1297

here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl -fsSL --retry 3 -o "$work/crate" "https://static.crates.io/crates/webpki-roots/webpki-roots-$WEBPKI_ROOTS_VERSION.crate"
echo "$WEBPKI_ROOTS_SHA256  $work/crate" | sha256sum -c --quiet
tar -xzOf "$work/crate" "webpki-roots-$WEBPKI_ROOTS_VERSION/src/lib.rs" > "$work/lib.rs"

cat > "$work/make.py" <<'PY'
import base64, hashlib, re, sys

source, version = open(sys.argv[1], encoding="utf-8").read(), sys.argv[2]
entry = re.compile(
    r'\* Label: "(?P<label>[^\n]*)"\n.*?\* SHA256 Fingerprint: (?P<print>[0-9a-f:]{95})\n\s*\* -----BEGIN CERTIFICATE-----\n'
    r"(?P<text>.*?)\s*\* -----END CERTIFICATE-----\n\s*\*/\s*TrustAnchor \{.*?name_constraints: (?P<names>None|Some\(Der::from_slice\(b\"(?P<bytes>[^\n]*)\"\)\))\s*\}",
    re.S,
)
print(f"""// Written by roots.sh from webpki-roots {version}, Mozilla's list of roots for TLS servers. Do not edit.
#include "tls_internal.h"

const itc_tls_bundled_root itc_tls_bundled_roots[] = {{""")
count = 0
for found in entry.finditer(source):
    text = "".join(re.findall(r"[A-Za-z0-9+/=]+", found["text"]))
    der = base64.b64decode(text, validate=True)
    if hashlib.sha256(der).hexdigest() != found["print"].replace(":", ""):
        sys.exit(f"{found['label']}: its fingerprint is another")
    names, names_len = "NULL", 0
    if found["bytes"]:
        raw = found["bytes"].encode("ascii").decode("unicode_escape").encode("latin-1")
        # The crate leaves out the SEQUENCE these stand in.
        raw = bytes([0x30, len(raw)]) + raw
        assert len(raw) < 128
        names, names_len = '"' + "".join(f"\\{byte:03o}" for byte in raw) + '"', len(raw)
    print(f"    // {found['label']}")
    lines = [text[at : at + 108] for at in range(0, len(text), 108)]
    print("    {" + "\n     ".join(f'"{line}"' for line in lines) + f",\n     {names}, {names_len}}},")
    count += 1
if count != source.count("TrustAnchor {"):
    sys.exit(f"{count} roots read of {source.count('TrustAnchor {')}")
print("};\nconst size_t itc_tls_bundled_root_count = sizeof itc_tls_bundled_roots / sizeof itc_tls_bundled_roots[0];")
PY
python3 -I "$work/make.py" "$work/lib.rs" "$WEBPKI_ROOTS_VERSION" > "$work/roots.c"
if [ "${1:-}" = --check ]; then
  cmp "$work/roots.c" "$here/shim/roots.c"
else
  cp "$work/roots.c" "$here/shim/roots.c"
fi
