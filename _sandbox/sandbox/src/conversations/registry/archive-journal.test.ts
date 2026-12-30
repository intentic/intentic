import { archiveJournal } from "./archive-journal.js";

const since = (journal: ReturnType<typeof archiveJournal>, version: number) => {
    const moved = journal.since(version);
    return moved === undefined ? "any" : [...moved].join(" ");
};

test("names what moved after the line somebody read up to", () => {
    const journal = archiveJournal();
    const start = journal.version();
    expect(since(journal, start)).toBe("");
    journal.moved("a");
    const read = journal.version();
    journal.moved("b");
    journal.moved("a");
    expect([start, read, journal.version()].map((version) => since(journal, version))).toEqual(["a b", "b a", ""]);
});

test("cannot say which moved to whoever read before every card did, or before the lines it still keeps", () => {
    const journal = archiveJournal(4);
    journal.moved("a");
    const before = journal.version();
    journal.allMoved();
    const after = journal.version();
    expect([since(journal, before), since(journal, after)]).toEqual(["any", ""]);

    const read = ["b", "c", "d", "e", "f"].map((id) => {
        journal.moved(id);
        return journal.version();
    });
    // The fifth line let the oldest two go.
    expect(read.map((version) => since(journal, version))).toEqual(["any", "d e f", "e f", "f", ""]);
    expect(since(journal, after)).toBe("any");
});
