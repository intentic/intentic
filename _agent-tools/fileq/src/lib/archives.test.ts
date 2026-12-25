import { looksLikeTar, parseTarListing, tarEntries, zipEntries } from "./archives.js";
import { tarBytes, zipBytes } from "../testing.js";

test("a zip's folder entries are marked, and each member carries both its sizes", () => {
    const entries = zipEntries(zipBytes({ "docs/": "", "docs/a.txt": "same\n".repeat(200) }));
    expect(entries.map(({ path, size, directory }) => [path, size, directory])).toEqual([
        ["docs/", 0, true],
        ["docs/a.txt", 1000, false],
    ]);
    expect(entries[1]?.packed).toBeLessThan(1000);
});

test("a tar path too long for the name field survives the block that carries it; what is no tar is refused, not read as empty", () => {
    const long = `deep/${"nested/".repeat(20)}file.txt`;
    expect(tarEntries(tarBytes({ [long]: "x", "next.txt": "yy" })).map((entry) => [entry.path, entry.size])).toEqual([
        [long, 1],
        ["next.txt", 2],
    ]);
    expect(() => tarEntries(new TextEncoder().encode("just some text, not an archive at all"))).toThrow(/not a tar/);
    expect(looksLikeTar(new Uint8Array(600))).toBe(false);
});

// `tar -tvf` as each tar prints it: GNU's `mode owner/group size date time path`, bsdtar's `mode links owner group size
// month day time path`, and which rows lose what follows an arrow.
test.each([
    ["a GNU folder", "drwxr-xr-x root/root         0 2024-03-01 09:15 site/", { path: "site/", size: undefined, directory: true }],
    ["a GNU name and owner with spaces", "-rw-r--r-- Ala Kowalska/Domain Users  2048 2024-03-01 09:15 site/my notes.txt", { path: "site/my notes.txt", size: 2048 }],
    ["a symbolic link", "lrwxrwxrwx root/root         0 2024-03-01 09:15 site/link -> site/my notes.txt", { path: "site/link", size: 0 }],
    ["a GNU hard link", "hrw-r--r-- root/root         0 2024-03-01 09:15 site/copy link to site/a.txt", { path: "site/copy", size: 0 }],
    ["a bsdtar hard link", "hrw-r--r--  0 root   root        0 Mar  1  2019 site/twin link to site/a.txt", { path: "site/twin", size: 0 }],
    ["a plain file whose name holds an arrow", "-rw-r--r-- root/root         5 2024-03-01 09:15 site/a -> b.txt", { path: "site/a -> b.txt", size: 5 }],
    ["a bsdtar folder on Windows", "drwxrwxrwx  0 0      0           0 Dec 19 18:05 site/\r", { path: "site/", size: undefined, directory: true }],
    ["a bsdtar group with a space", "-rw-r--r--  0 alice  Domain Users 2048 Mar 01  2024 site/my notes.txt", { path: "site/my notes.txt", size: 2048 }],
    ["a bsdtar name that ends like a GNU row", "-rw-r--r--  0 root   root        1 Mar  1  2019 notes 12 2024-01-01 10:00 x", { path: "notes 12 2024-01-01 10:00 x", size: 1 }],
])("a listing row: %s", (_, row, expected) => {
    expect(parseTarListing(`tar: Removing leading '/' from member names\n${row}\n`)).toEqual([{ packed: undefined, directory: false, ...expected }]);
});
