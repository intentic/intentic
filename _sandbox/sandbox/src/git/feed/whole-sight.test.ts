import { mayHoldGitlinks } from "./whole-sight.js";

// Builds a minimal valid Git index (v2/v3) from entry specs and trailing extensions.
const buildIndex = (
    entries: readonly { readonly mode: number; readonly path: string; readonly extended?: boolean }[],
    extensions: readonly { readonly sig: string; readonly body: Buffer }[] = [],
    version = 2,
): Buffer => {
    const header = Buffer.alloc(12);
    header.write("DIRC", 0, "ascii");
    header.writeUInt32BE(version, 4);
    header.writeUInt32BE(entries.length, 8);
    const parts: Buffer[] = [header];
    for (const entry of entries) {
        const name = Buffer.from(entry.path, "utf8");
        const headerBytes = version === 3 && entry.extended === true ? 64 : 62;
        const rawLen = headerBytes + name.length + 1;
        const paddedLen = (rawLen + 7) & ~7;
        const buf = Buffer.alloc(paddedLen);
        buf.writeUInt32BE(entry.mode, 24);
        const flags = Math.min(name.length, 0x0fff) | (version === 3 && entry.extended === true ? 0x4000 : 0);
        buf.writeUInt16BE(flags, 60);
        name.copy(buf, headerBytes);
        parts.push(buf);
    }
    for (const ext of extensions) {
        const extHeader = Buffer.alloc(8);
        extHeader.write(ext.sig, 0, 4, "ascii");
        extHeader.writeUInt32BE(ext.body.length, 4);
        parts.push(extHeader, ext.body);
    }
    parts.push(Buffer.alloc(20)); // trailing SHA-1 checksum
    return Buffer.concat(parts);
};

test("ordinary v2 index with `link/` and `uplink/` in its TREE cache-tree extension is not flagged as a split index or gitlink", () => {
    const treeBody = Buffer.from(`\x002 0\nlink\x003 0\n${"x".repeat(20)}uplink\x006 0\n${"y".repeat(20)}`, "latin1");
    const index = buildIndex(
        [
            { mode: 0o100644, path: "src/link/index.ts" },
            { mode: 0o100755, path: "src/uplink/run.sh" },
        ],
        [{ sig: "TREE", body: treeBody }],
    );
    expect(index.includes(Buffer.from("link\0", "latin1"))).toBe(true);
    expect(mayHoldGitlinks(index)).toBe(false);
});

test("v2 and v3 indexes with a 160000 gitlink entry are flagged", () => {
    const v2 = buildIndex([
        { mode: 0o100644, path: "README.md" },
        { mode: 0o160000, path: "vendor/sub" },
    ]);
    expect(mayHoldGitlinks(v2)).toBe(true);
    const v3 = buildIndex(
        [
            { mode: 0o100644, path: "a.ts", extended: true },
            { mode: 0o160000, path: "sub", extended: true },
        ],
        [],
        3,
    );
    expect(mayHoldGitlinks(v3)).toBe(true);
});

test("v2 index with a real `link` split-index extension is flagged", () => {
    const index = buildIndex([{ mode: 0o100644, path: "a.ts" }], [{ sig: "link", body: Buffer.alloc(24) }]);
    expect(mayHoldGitlinks(index)).toBe(true);
});

test("random 00 00 e0 00 bytes inside an extension body or SHA do not false-positive as a gitlink mode", () => {
    const index = buildIndex(
        [{ mode: 0o100644, path: "a.ts" }],
        [{ sig: "TREE", body: Buffer.from([0x00, 0x00, 0xe0, 0x00, 0x01, 0x02]) }],
    );
    expect(mayHoldGitlinks(index)).toBe(false);
});

test("v4, malformed or truncated indexes fail conservatively to true", () => {
    expect(mayHoldGitlinks(buildIndex([{ mode: 0o100644, path: "a.ts" }], [], 4))).toBe(true);
    expect(mayHoldGitlinks(Buffer.from("not an index"))).toBe(true);
    expect(mayHoldGitlinks(buildIndex([{ mode: 0o100644, path: "a.ts" }]).subarray(0, 40))).toBe(true);
});
