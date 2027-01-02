import { createHash } from "node:crypto";
import { ignoreMatcher as residueIgnoreMatcher } from "../ignores/residue.js";
import { classify, ignoreMatcher, parseListing } from "../project/project-files.js";
import { IGNORES, PROJECT_IGNORES } from "../ssh.js";

test("parsing, ignore-matching and classifying a 5,000-file project avoids per-path splits and plain-name regex scans", () => {
    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);
    const parts: string[] = [];
    for (let i = 0; i < 5_000; i += 1) {
        const path = `packages/pkg-${String(i % 25).padStart(2, "0")}/src/module-${i}.ts`;
        if (i === 4_999) {
            parts.push(path, "-", "-");
        } else {
            parts.push(path, String(100 + (i % 500)), i % 20 === 0 ? hashB : hashA);
        }
    }
    const raw = `${parts.join("\0")}\0`;

    const ignorePaths = Array.from({ length: 5_000 }, (_, i) => {
        switch (i % 10) {
            case 0:
                return `packages/pkg-${i % 20}/node_modules/lib/index.js`;
            case 1:
                return `packages/pkg-${i % 20}/dist/bundle.js`;
            case 2:
                return `packages/pkg-${i % 20}/.git/HEAD`;
            case 3:
                return `packages/pkg-${i % 20}/.env.local`;
            case 4:
                return `crates/app/target/debug/bin-${i}`;
            default:
                return `packages/pkg-${i % 20}/src/file-${i}.ts`;
        }
    });

    const projectIgnored = ignoreMatcher(PROJECT_IGNORES);
    const residueIgnored = residueIgnoreMatcher(IGNORES);

    const splitSpy = jest.spyOn(String.prototype, "split");
    const testSpy = jest.spyOn(RegExp.prototype, "test");
    try {
        const remote = parseListing(raw, "linux");
        const local = new Map(remote);
        const agreed = new Map<string, string>();
        let idx = 0;
        for (const [path, entry] of remote) {
            if (entry !== "other") {
                agreed.set(path, hashA);
                if (idx % 20 === 0) {
                    local.set(path, { size: entry.size, hash: hashA });
                }
            }
            idx += 1;
        }

        let projHits = 0;
        for (const path of ignorePaths) {
            if (projectIgnored(path)) {
                projHits += 1;
            }
        }
        let residueHits = 0;
        for (let i = 0; i < 2_000; i += 1) {
            if (residueIgnored(ignorePaths[i]!)) {
                residueHits += 1;
            }
        }

        const classified = classify(local, remote, agreed, { current: true, unchangedHere: new Map() });
        const measured = splitSpy.mock.calls.length + testSpy.mock.calls.length;

        const digest = createHash("sha256")
            .update(
                JSON.stringify({ changes: classified.changes.slice(0, 20), totalChanges: classified.changes.length, agreed: classified.agreed.size }),
            )
            .digest("hex")
            .slice(0, 16);

        expect(remote.size).toBe(5_000);
        expect(projHits).toBe(2_500);
        expect(residueHits).toBe(600);
        expect(classified.changes).toHaveLength(250);

        const result = `${remote.size}/${projHits}/${residueHits}/${classified.changes.length}/${digest}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF machine-project-listing ${measured} ${result}\n`);
        } else {
            expect(measured).toBeLessThanOrEqual(3_000);
        }
    } finally {
        splitSpy.mockRestore();
        testSpy.mockRestore();
    }
});
