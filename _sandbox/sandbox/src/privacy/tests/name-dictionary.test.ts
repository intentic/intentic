import { PRIVACY_DICTIONARY_SAMPLE_MAX } from "@intentic/sandbox-contract/schemas/privacy";
import { lookUpName, nameDictionary } from "../name-dictionary.js";

// The dictionary as the owner reads it on the privacy page: the detector's own lists, counted, and for a query what
// the detector makes of it. Read from the lists the detector reads, so a word added there shows here without a copy.

describe("a query", () => {
    test("a start of a word browses the listed words beginning with it, alphabetically, a page at most", () => {
        const { matches } = nameDictionary("Kow");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches.every((match) => match.word.startsWith("kow"))).toBe(true);
        expect(matches.map((match) => match.word)).toEqual(matches.map((match) => match.word).toSorted((a, b) => a.localeCompare(b, "pl")));
        expect(nameDictionary("a").matches).toHaveLength(PRIVACY_DICTIONARY_SAMPLE_MAX);
    });

    test("a listed first name alone is not masked; a first name with a listed surname is", () => {
        const single = lookUpName("anna");
        expect(single).toMatchObject({ found: false, words: [{ firstName: true, never: false }] });
        const full = lookUpName("jan   kowalski");
        expect(full.found).toBe(true);
        expect(full.words.map((word) => [word.firstName, word.surname])).toEqual([
            [true, false],
            [false, true],
        ]);
        // Written as a name is, whatever case it was typed in, one space between its words.
        expect(full.text.split(" ").map((word) => word.charAt(0) === word.charAt(0).toUpperCase())).toEqual([true, true]);
    });

    test("a full name browses nothing, and what no list could hold is no lookup at all", () => {
        expect(nameDictionary("jan kowalski").matches).toEqual([]);
        expect(nameDictionary("1234").lookup).toBeUndefined();
        expect(nameDictionary("   ").lookup).toBeUndefined();
        expect(nameDictionary("a b c d e f").lookup).toBeUndefined();
    });
});

describe("as the owner set it", () => {
    const own = {
        off: ["first-names-en"],
        lists: [
            {
                id: "ua",
                title: "Ukrainian names",
                kind: "first-name" as const,
                matching: "as-written" as const,
                words: ["Qwertyna", "qwertyna", "Zqxa"],
                on: true,
            },
        ],
    };

    test("a list switched off says so and drops out of the totals; an own list is listed with its title", () => {
        const plain = nameDictionary();
        const set = nameDictionary(undefined, own);
        expect(plain.lists.every((list) => list.on)).toBe(true);
        expect(set.lists.find((list) => list.id === "first-names-en")?.on).toBe(false);
        expect(set.lists.find((list) => list.id === "ua")).toMatchObject({
            own: true,
            title: "Ukrainian names",
            kind: "first-name",
            count: 2,
            on: true,
        });
        expect(set.totals.firstNames).toBeLessThan(plain.totals.firstNames + 2);
    });

    test("an own list's words are browsed with the rest, and a lookup reads the lexicon the shield reads", () => {
        expect(nameDictionary("qwer", own).matches).toEqual([{ word: "qwertyna", lists: ["ua"] }]);
        expect(nameDictionary("Qwertyna Nowak").lookup?.found).toBe(false);
        expect(nameDictionary("Qwertyna Nowak", own).lookup?.found).toBe(true);
    });
});
