import { FREEZE_STAMP, freezeStamp } from "./freeze-inputs.js";

// The freeze is skipped when this stamp matches the last clean one, so every input the freeze reads has to move it: a
// stamp that stayed put while one changed would keep a stale record of the shapes every stored file is checked against.

const RECORDS = ['{\n  "a": []\n}\n', '{\n  "a": {}\n}\n'];
const CURRENT = new Map([["workspace:a.json", "{ a: string }"]]);
const RELEASES = [{ tag: "v1.0.0", day: "2026-11-01", blob: "1".repeat(40) }, { tag: "v1.1.0", day: "2026-11-20" }];
const SOURCES = ["freeze code", "release ordering"];

test("the stamp is the same for the same inputs, and reads as one", () => {
    expect(freezeStamp(RECORDS, CURRENT, RELEASES, SOURCES)).toBe(freezeStamp([...RECORDS], new Map(CURRENT), [...RELEASES], [...SOURCES]));
    expect(freezeStamp(RECORDS, CURRENT, RELEASES, SOURCES).startsWith(FREEZE_STAMP)).toBe(true);
});

test("each record, a document's shape, a release's tag, day or blobs, and the freezing code each move the stamp", () => {
    const base = freezeStamp(RECORDS, CURRENT, RELEASES, SOURCES);
    const variants = [
        freezeStamp([`${RECORDS[0]} `, RECORDS[1]!], CURRENT, RELEASES, SOURCES),
        freezeStamp([RECORDS[0]!, `${RECORDS[1]} `], CURRENT, RELEASES, SOURCES),
        freezeStamp(RECORDS, new Map([["workspace:a.json", "{ a?: string }"]]), RELEASES, SOURCES),
        freezeStamp(RECORDS, new Map([...CURRENT, ["workspace:b.json", "{ b: number }"]]), RELEASES, SOURCES),
        freezeStamp(RECORDS, CURRENT, [...RELEASES, { tag: "v1.2.0", day: "2026-12-01" }], SOURCES),
        freezeStamp(RECORDS, CURRENT, [{ ...RELEASES[0]!, day: "2026-11-02" }, RELEASES[1]!], SOURCES),
        freezeStamp(RECORDS, CURRENT, [{ ...RELEASES[0]!, blob: "2".repeat(40) }, RELEASES[1]!], SOURCES),
        // A tag that now carries a record where it had none.
        freezeStamp(RECORDS, CURRENT, [RELEASES[0]!, { ...RELEASES[1]!, blob: "3".repeat(40) }], SOURCES),
        freezeStamp(RECORDS, CURRENT, [RELEASES[0]!, { ...RELEASES[1]!, defaults: "4".repeat(40) }], SOURCES),
        freezeStamp(RECORDS, CURRENT, RELEASES, ["freeze code changed", "release ordering"]),
        freezeStamp(RECORDS, CURRENT, RELEASES, ["freeze code", "release ordering changed"]),
    ];
    expect(new Set([base, ...variants]).size).toBe(variants.length + 1);
});
