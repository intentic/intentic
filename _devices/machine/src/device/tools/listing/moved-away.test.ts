import { listingAnswer, movedAwayFrom } from "./moved-away.js";

const KEPT = { slug: "sandbox-850b3ad46a90", name: "shop", to: "omen", movedAt: 1_765_000_000_000, keepUntil: 1_765_604_800_000, diskBytes: 4_200_000_000 };

test("ic's kept copies are read past what it said first, less a row that does not parse; no answer is not `keeps nothing`", () => {
    expect(movedAwayFrom(`ic: a newer ic is staged\n${JSON.stringify({ movedAway: [{ slug: "no-dates" }, KEPT, "junk"] })}\r\n`)).toEqual([KEPT]);
    expect(movedAwayFrom('{"movedAway":[]}')).toEqual([]);
    for (const none of ["", "error: unrecognized subcommand 'moved'", "{not json", '{"sandboxes":[]}']) {
        expect(movedAwayFrom(none)).toBeUndefined();
    }
});

// The bare list is what every daemon from before the kept copies reads.
test("the listing is the bare rows unless the kept copies are asked for, and leaves them out when ic cannot say", () => {
    const rows = [{ slug: "work" }];
    expect(listingAnswer(rows, false, [KEPT])).toEqual(rows);
    expect(listingAnswer(rows, true, [KEPT])).toEqual({ sandboxes: rows, movedAway: [KEPT] });
    expect(listingAnswer(rows, true, undefined)).toEqual({ sandboxes: rows });
});
