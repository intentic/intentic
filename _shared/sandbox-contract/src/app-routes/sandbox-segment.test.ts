import { type NamedSandbox, sandboxOfSegment, sandboxSegment, sandboxSlug } from "./sandbox-segment.js";

// An address names its sandbox by name and the tail of its id, read back to the same sandbox whatever the name says.

const INTENTIC: NamedSandbox = { id: `cmtu1eqyv0001dawma7zi4n3i`, name: `Intentic` };
const API: NamedSandbox = { id: `cmtu1f0aa0002dawmk82p1q7`, name: `My API` };
const LISTED = [INTENTIC, API];

const TWIN: NamedSandbox = { id: `cmtu9zzzz0009xxxxq7zi4n3i`, name: `Twin` };
const ODD: NamedSandbox = { id: `e2e-sandbox`, name: `E2E` };

it.each([
    [`My API`, `my-api`],
    [`  Café — Ünïcode!! `, `cafe-unicode`],
    [`🚀`, ``],
    // Cut back to a whole word, unless the first word is the whole of it.
    [`the quick brown fox jumps over the lazy dog and keeps on running`, `the-quick-brown-fox-jumps-over-the-lazy`],
    [`a`.repeat(60), `a`.repeat(40)],
])(`writes the name %s as %s`, (name, slug) => {
    expect(sandboxSlug(name)).toBe(slug);
});

it.each([
    [`its name's words and the last six characters of its id`, API, LISTED, `my-api-82p1q7`],
    [`the key alone for a name with no words`, { ...INTENTIC, name: `🚀` }, LISTED, `zi4n3i`],
    [`more of the id while another listed one ends the same way`, INTENTIC, [...LISTED, TWIN], `intentic-a7zi4n3i`],
    [`the whole id for one with no tail to stand for it`, ODD, [], `e2e-sandbox`],
])(`a sandbox's segment is %s`, (_case, sandbox, listed, segment) => {
    expect(sandboxSegment(sandbox, listed)).toBe(segment);
});

it(`reads back every segment written, for every listed sandbox`, () => {
    const listed = [...LISTED, TWIN, ODD];
    expect(listed.map((sandbox) => sandboxOfSegment(sandboxSegment(sandbox, listed), listed))).toEqual(listed);
});

it.each([
    [`a whole id, as addresses from before named it`, INTENTIC.id, LISTED, INTENTIC],
    [`the id's tail under a name from before a rename`, `old-name-zi4n3i`, LISTED, INTENTIC],
    [`the name's own, of two whose ids end alike`, `twin-zi4n3i`, [...LISTED, TWIN], TWIN],
    [`none when neither's name decides`, `other-zi4n3i`, [...LISTED, TWIN], undefined],
    [`none for a key too short`, `intentic-n3i`, LISTED, undefined],
    [`none for a key no listed id ends with`, `intentic-abcdef`, LISTED, undefined],
])(`the sandbox a segment names is %s`, (_case, segment, listed, sandbox) => {
    expect(sandboxOfSegment(segment, listed)).toBe(sandbox);
});
