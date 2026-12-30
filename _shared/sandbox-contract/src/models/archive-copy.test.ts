import { archiveAfter, byFiled, mergedByFiled } from "./archive-copy.js";

const card = (id: string, archivedAt: number, title = id) => ({ id, archivedAt, title });
const ids = (cards: readonly { readonly id: string }[]) => cards.map(({ id }) => id).join("");

test("files the newest first, and settles the cards one press filed together by their ids", () => {
    expect(ids([card("b", 1), card("c", 2), card("a", 1), card("d", 3)].sort(byFiled))).toBe("dcab");
});

describe("archiveAfter", () => {
    const held = [card("d", 4), card("c", 3), card("a", 1), card("b", 1)];

    it("is the answer's own cards where it is whole, whatever was held", () => {
        const agents = [card("x", 1)];
        expect(archiveAfter(held, { agents })).toBe(agents);
        expect(archiveAfter(held, { agents: [] })).toEqual([]);
    });

    it("is the very copy held where nothing moved", () => {
        expect(archiveAfter(held, { since: "t", agents: [], gone: [] })).toBe(held);
        // A sandbox may leave out a list with nothing in it.
        expect(archiveAfter(held, { since: "t", agents: [] })).toBe(held);
    });

    it("lays what moved over the copy where it belongs now, and takes out what left", () => {
        const after = archiveAfter(held, { since: "t", agents: [card("e", 5), card("a", 1, "renamed"), card("c", 0)], gone: ["d", "never-held"] });
        expect(after.map(({ id, title }) => [id, title])).toEqual([
            ["e", "e"],
            ["a", "renamed"],
            ["b", "b"],
            ["c", "c"],
        ]);
        // One that did not move stays the same object to whoever draws it.
        expect(after[2]).toBe(held[3]);
    });

    it("keeps a card that left and came back in one answer", () => {
        expect(ids(archiveAfter(held, { since: "t", agents: [card("d", 9)], gone: ["d"] }))).toBe("dcab");
    });
});

test("merges two lists in that order as one, whichever runs out first", () => {
    const left = [card("d", 4), card("b", 2)];
    expect(mergedByFiled(left, [])).toBe(left);
    expect(ids(mergedByFiled(left, [card("e", 5), card("c", 3), card("a", 1)]))).toBe("edcba");
    expect(ids(mergedByFiled([], left))).toBe("db");
});
