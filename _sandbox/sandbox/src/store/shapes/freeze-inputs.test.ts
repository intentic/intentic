import { FREEZE_STAMP, freezeStamp } from "./freeze-inputs.js";

// The freeze is skipped when this stamp matches the last clean one, so every input the freeze reads has to move it: a
// stamp that stayed put while one changed would keep a stale record of the shapes every stored file is checked against.

const RECORD = '{\n  "a": []\n}\n';
const CURRENT = new Map([["workspace:a.json", "{ a: string }"]]);
const RELEASES = [{ tag: "v1.0.0", day: "2026-11-01", blob: "1".repeat(40) }, { tag: "v1.1.0", day: "2026-11-20" }];
const SOURCES = ["freeze code", "release ordering"];

test("the stamp is the same for the same inputs, and reads as one", () => {
    expect(freezeStamp(RECORD, CURRENT, RELEASES, SOURCES)).toBe(freezeStamp(RECORD, new Map(CURRENT), [...RELEASES], [...SOURCES]));
    expect(freezeStamp(RECORD, CURRENT, RELEASES, SOURCES).startsWith(FREEZE_STAMP)).toBe(true);
});

test("the record, a document's shape, a release's tag, day or blob, and the freezing code each move the stamp", () => {
    const base = freezeStamp(RECORD, CURRENT, RELEASES, SOURCES);
    const variants = [
        freezeStamp(`${RECORD} `, CURRENT, RELEASES, SOURCES),
        freezeStamp(RECORD, new Map([["workspace:a.json", "{ a?: string }"]]), RELEASES, SOURCES),
        freezeStamp(RECORD, new Map([...CURRENT, ["workspace:b.json", "{ b: number }"]]), RELEASES, SOURCES),
        freezeStamp(RECORD, CURRENT, [...RELEASES, { tag: "v1.2.0", day: "2026-12-01" }], SOURCES),
        freezeStamp(RECORD, CURRENT, [{ ...RELEASES[0]!, day: "2026-11-02" }, RELEASES[1]!], SOURCES),
        freezeStamp(RECORD, CURRENT, [{ ...RELEASES[0]!, blob: "2".repeat(40) }, RELEASES[1]!], SOURCES),
        // A tag that now carries the record where it had none.
        freezeStamp(RECORD, CURRENT, [RELEASES[0]!, { ...RELEASES[1]!, blob: "3".repeat(40) }], SOURCES),
        freezeStamp(RECORD, CURRENT, RELEASES, ["freeze code changed", "release ordering"]),
        freezeStamp(RECORD, CURRENT, RELEASES, ["freeze code", "release ordering changed"]),
    ];
    expect(new Set([base, ...variants]).size).toBe(variants.length + 1);
});
