#!/usr/bin/env python3
"""The system's words in every language, and a console font that can show them: languages.py <../locales> <fonts> <out dir>

Writes each language's file without the room that only whoever edits it needs, `names`, which is what the languages call
themselves, and console-16.font and console-32.font, Terminus as the base hands it to the kernel (../base/console.blood), with
two half blocks of our own. A letter the console would have to leave out stops the build.
"""
import json, pathlib, struct, sys

words, fonts, out = map(pathlib.Path, sys.argv[1:])
languages = {file.stem: json.loads(file.read_text()) for file in sorted(words.glob("*.json"))}
# English first: whoever answers nothing gets that.
languages = {"en": languages.pop("en"), **languages}

(out / "locales").mkdir()
for code, said in languages.items():
    (out / "locales" / f"{code}.json").write_text(json.dumps(said, ensure_ascii=False, separators=(",", ":")))
(out / "locales" / "names").write_text("".join(f"{code} {said['name']}\n" for code, said in languages.items()))


def read(file):
    """A PC Screen Font: its width and height, the picture of each sign, and which sign each letter is."""
    raw = file.read_bytes()
    if raw[:4] == b"\x72\xb5\x4a\x86":
        _, start, flags, count, size, height, width = struct.unpack_from("<7I", raw, 4)
        letters = [part.split(b"\xfe")[0].decode() for part in raw[start + count * size :].split(b"\xff")]
        assert flags & 1
    else:
        assert raw[:2] == b"\x36\x04"
        mode, size = raw[2:4]
        start, count, width, height = 4, 512 if mode & 1 else 256, 8, size
        table = "".join(map(chr, struct.unpack(f"<{(len(raw) - start - count * size) // 2}H", raw[start + count * size :])))
        letters = [part.split("\ufffe")[0] for part in table.split("\uffff")]
        assert mode & 2
    pictures = [raw[start + i * size : start + (i + 1) * size] for i in range(count)]
    return width, height, pictures, {letter: sign for sign in range(count) for letter in letters[sign]}


def texts(tree):
    return [text for one in tree.values() for text in texts(one)] if isinstance(tree, dict) else [tree]


def halves(width, height, pictures, signs):
    """Draws the upper and the lower half block where two crossings of double lines were, which no language here writes: the
    font has room for 512 signs and no more. Two rows of a QR code go into each line with them (../base/qr.blood)."""
    row = (width + 7) // 8
    for gone, half, top in (("\u256c", "\u2580", True), ("\u256a", "\u2584", False)):
        sign = signs.pop(gone)
        for letter in [letter for letter, other in signs.items() if other == sign]:
            del signs[letter]
        lit = b"\xff" * row
        pictures[sign] = b"".join(lit if (line < height // 2) == top else b"\0" * row for line in range(height))
        signs[half] = sign


for size in (16, 32):
    width, height, pictures, signs = read(fonts / f"ter-v{size}n.psf")
    halves(width, height, pictures, signs)
    for code, said in languages.items():
        missing = {letter for text in [said["name"], *texts(said["console"]), *texts(said["pair"])] for letter in text} - signs.keys()
        if missing:
            sys.exit(f"the console cannot show {' '.join(sorted(missing))}, which {code}.json has")
    # The kernel wants 32 rows for each sign, whatever its height.
    rows = b"".join(picture.ljust((width + 7) // 8 * 32, b"\0") for picture in pictures)
    pairs = b"".join(struct.pack("<2H", ord(letter), sign) for letter, sign in signs.items())
    (out / f"console-{size}.font").write_bytes(struct.pack("<4H", width, height, len(pictures), len(signs)) + pairs + rows)
