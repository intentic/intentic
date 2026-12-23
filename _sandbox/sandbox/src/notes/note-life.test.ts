import { DAY_MS } from "../system/chore-clock.js";
import { daysLeft, describesFolder, keepDaysFor, NOTE_DAYS, NOTES_ROOM_BYTES } from "./note-life.js";
import { noteHeader } from "./note-header.js";
import { lastWanted, notesTouched, withPresent, withTurn, type NoteLedger } from "./note-uses.js";

const START = Date.parse("2026-03-02T09:00:00Z");
const day = (n: number): number => START + n * DAY_MS;
const NOTE = "knowledge/decision/tea.md";
const EMPTY: NoteLedger = { days: [], notes: {} };

const worked = (ledger: NoteLedger, from: number, to: number): NoteLedger => {
    let next = ledger;
    for (let n = from; n <= to; n += 1) {
        next = withTurn(next, { conversationId: `idle-${n}`, opened: [], written: [] }, day(n));
    }
    return next;
};
const left = (ledger: NoteLedger, now: number): number => daysLeft(ledger.days, lastWanted(ledger.notes[NOTE], START, now), NOTE_DAYS);

test("an unopened note's days run down only on days an agent worked", () => {
    const written = withTurn(EMPTY, { conversationId: "author", opened: [], written: [NOTE] }, day(0));
    expect(left(written, day(0))).toBe(NOTE_DAYS);
    expect(left(worked(written, 1, 10), day(10))).toBe(NOTE_DAYS - 10);
    // A month with nobody here costs it nothing.
    expect(left(worked(written, 1, 10), day(40))).toBe(NOTE_DAYS - 10);
    expect(left(worked(written, 1, NOTE_DAYS), day(NOTE_DAYS))).toBe(0);
});

test("one conversation opening it starts the days again, and counts once however often it reads", () => {
    const base = worked(withTurn(EMPTY, { conversationId: "author", opened: [], written: [NOTE] }, day(0)), 1, 50);
    const read = withTurn(withTurn(base, { conversationId: "reader", opened: [NOTE], written: [] }, day(50)), { conversationId: "reader", opened: [NOTE], written: [] }, day(51));
    expect(Object.keys(read.notes[NOTE]?.opens ?? {})).toEqual(["reader"]);
    expect(left(read, day(51))).toBe(NOTE_DAYS);
});

test("the conversation that wrote a note does not count as opening it", () => {
    const written = withTurn(EMPTY, { conversationId: "author", opened: [], written: [NOTE] }, day(0));
    expect(withTurn(written, { conversationId: "author", opened: [NOTE], written: [] }, day(3)).notes[NOTE]?.opens).toEqual({});
    // Looked up first, then corrected: that is a use, and the conversation is a writer from then on.
    const corrected = withTurn(written, { conversationId: "second", opened: [NOTE], written: [NOTE] }, day(4)).notes[NOTE];
    expect(corrected?.opens).toEqual({ second: day(4) });
    expect(corrected?.writers).toEqual(["author", "second"]);
});

test("a note there before counting began, or back from the trash, gets its full time", () => {
    const idle = worked(EMPTY, 0, 80);
    const adopted = withPresent(idle, new Set([NOTE]), day(80));
    expect(left(adopted, day(80))).toBe(NOTE_DAYS);
    // Removed, forgotten once long gone, then restored: its first day is the day it is back.
    const forgotten = withPresent(worked(adopted, 81, 140), new Set(), day(140));
    expect(forgotten.notes).toEqual({});
    expect(left(withPresent(forgotten, new Set([NOTE]), day(141)), day(141))).toBe(NOTE_DAYS);
});

test("a fuller folder gives an unopened note fewer days, never fewer than two weeks of work", () => {
    expect(keepDaysFor(0)).toBe(NOTE_DAYS);
    expect(keepDaysFor(NOTES_ROOM_BYTES)).toBe(NOTE_DAYS);
    expect(keepDaysFor(NOTES_ROOM_BYTES * 2)).toBe(NOTE_DAYS / 2);
    expect(keepDaysFor(NOTES_ROOM_BYTES * 100)).toBe(14);
});

test("only files in a declared folder are notes, and a printed path only from its reader", () => {
    const folders = [{ folder: "knowledge", extension: "intentic.knowledge", managed: true, reader: "kb read" }];
    expect(
        notesTouched(folders, [
            { path: NOTE, how: "opened", printedBy: "kb read tea | head -40" },
            { path: "knowledge/person/ada.md", how: "opened", printedBy: "kb list" },
            { path: "docs/index.md", how: "opened" },
            { path: "knowledge/person/bo.md", how: "written" },
        ]),
    ).toEqual({ opened: [NOTE], written: ["knowledge/person/bo.md"] });
});

test("a note is named by its header, else its heading, else its file name", () => {
    expect(noteHeader(NOTE, `---\ntype: decision\ntitle: "Tea over coffee"\nkeep: true\n---\n# Other\n`)).toEqual({ title: "Tea over coffee", type: "decision", keep: true });
    expect(noteHeader(NOTE, "# Tea first\n\ntitle: not a header\n")).toEqual({ title: "Tea first", keep: false });
    expect(noteHeader("knowledge/tea-over-coffee.md", "Plain words.")).toEqual({ title: "Tea over coffee", keep: false });
    expect([describesFolder("knowledge/_vocabulary.md"), describesFolder(NOTE)]).toEqual([true, false]);
});
