import { type AudienceFacts, audienceOf, hears, unattended, wantsEveryEnding } from "./agent-people.js";

/* WHO HEARS AN ENDING, past the default of whoever took part. */

const ADA = "ada@example.com";
const BOB = "bob@example.com";
const adas: AudienceFacts = { startedBy: ADA, owner: { email: ADA } };

test("whoever asked to be told when it is done hears that ending and nothing else of it, whatever they had chosen", () => {
    const facts: AudienceFacts = { ...adas, notify: [{ email: ADA, level: "none" }], tellWhenDone: [ADA, BOB] };
    expect(audienceOf(facts, "finished")).toEqual([ADA, BOB]);
    expect(audienceOf(facts, "asks")).toEqual([]);
    expect(hears(facts, "Bob@Example.com", "finished")).toBe(true);
});

test("asking to be told makes nobody one of its people", () => {
    expect(unattended({ tellWhenDone: [BOB] })).toBe(true);
});

test("every ending is wanted where it was chosen, not where it is the default", () => {
    expect(wantsEveryEnding(adas, ADA)).toBe(false);
    expect(wantsEveryEnding({ ...adas, notify: [{ email: ADA, level: "all" }] }, "Ada@Example.com")).toBe(true);
});
