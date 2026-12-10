import { listingAnswer, movedAwayFrom } from "./moved-away.js";

/* What `ic sandbox moved --json` prints, read as the contract's MovedAway rows: the parse is the whole interface, so it
is pinned here without an ic. */

const KEPT = {
    slug: "sandbox-850b3ad46a90",
    name: "shop",
    to: "omen",
    movedAt: 1_765_000_000_000,
    keepUntil: 1_765_604_800_000,
    diskBytes: 4_200_000_000,
};

it("reads ic's kept copies as MovedAway rows", () => {
    expect(movedAwayFrom(`${JSON.stringify({ movedAway: [KEPT, { slug: "s2", movedAt: 1, keepUntil: 2 }] })}\n`)).toEqual([
        KEPT,
        { slug: "s2", movedAt: 1, keepUntil: 2 },
    ]);
    expect(movedAwayFrom('{"movedAway":[]}')).toEqual([]);
});

it("drops a row that does not parse, not the answer", () => {
    expect(movedAwayFrom(JSON.stringify({ movedAway: [{ slug: "no-dates" }, KEPT, "junk"] }))).toEqual([KEPT]);
});

it("takes the answer from the last JSON line, after anything ic said first", () => {
    expect(movedAwayFrom(`ic: a newer ic is staged\n${JSON.stringify({ movedAway: [KEPT] })}\r\n`)).toEqual([KEPT]);
});

it("says nothing for an answer that is not one", () => {
    expect(movedAwayFrom("")).toBeUndefined();
    expect(movedAwayFrom("error: unrecognized subcommand 'moved'")).toBeUndefined();
    expect(movedAwayFrom("{not json")).toBeUndefined();
    expect(movedAwayFrom('{"sandboxes":[]}')).toBeUndefined();
});

it("answers the bare list unless the kept copies are asked for, and leaves them out when ic cannot say", () => {
    const rows = [{ slug: "work" }];
    expect(listingAnswer(rows, false, [KEPT])).toEqual(rows);
    expect(listingAnswer(rows, true, [KEPT])).toEqual({ sandboxes: rows, movedAway: [KEPT] });
    expect(listingAnswer(rows, true, [])).toEqual({ sandboxes: rows, movedAway: [] });
    expect(listingAnswer(rows, true, undefined)).toEqual({ sandboxes: rows });
});
