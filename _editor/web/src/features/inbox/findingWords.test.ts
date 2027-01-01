import type { InboxFinding } from "@intentic/extension-api";
import { findingLine, findingWords, openingOf } from "./findingWords";

/* What a row of the Inbox says in its two lines, whichever surface draws it. */

const finding = (patch: Partial<InboxFinding> = {}): InboxFinding => ({ id: `a`, facet: `ci`, title: `test fails on main`, move: `you`, severity: `danger`, ...patch });
const agent = { conversationId: `c`, stance: `needs-you`, label: `Your step` } as const;
const STEP = `Press Run on site-publish (the one in Apps, not in Actions). Then wait for the build, which takes four minutes.`;

it(`says where a finding is and what is owed, and leaves out what its short form says already`, () => {
    const told = { where: `web`, ref: `#12`, owes: `the checks fail` };
    expect(findingLine(findingWords(finding(told)))).toBe(`web · #12 · the checks fail`);
    expect(findingLine(findingWords(finding({ ...told, short: { subject: `test`, detail: `fails on main in web` } })))).toBe(`#12 · the checks fail`);
    // A name within another is not that name.
    expect(findingWords(finding({ where: `web`, short: { subject: `webstore publish`, detail: `fails` } })).place).toBe(`web`);
});

it(`cuts what an agent left to its opening, with the whole of it and why kept for the press`, () => {
    const { left, place, owes } = findingWords(finding({ where: `web`, ref: `#12`, owes: STEP, agent, outcome: { step: STEP, why: `The token expired.` } }));
    expect(left).toEqual({ line: `Press Run on site-publish`, whole: STEP, why: `The token expired.`, kind: `step` });
    // Not said a second time as what is owed.
    expect([place, owes]).toEqual([`web · #12`, undefined]);
    // The one line has no room for the place beside it.
    expect(findingLine(findingWords(finding({ where: `web`, owes: STEP, agent, outcome: { step: STEP } })))).toBe(`Your step · Press Run on site-publish`);
});

it(`says why one is still here where that is all its agent left`, () => {
    const gaveUp = finding({ ref: `#12`, owes: `its agent gave up`, outcome: { why: `I could not reproduce it. I ran it forty times.` } });
    expect(findingWords(gaveUp).left).toMatchObject({ line: `I could not reproduce it`, why: undefined, kind: `why` });
    expect(findingLine(findingWords(gaveUp))).toBe(`#12 · I could not reproduce it`);
    expect(findingWords(finding({ outcome: { why: `` } })).left).toBeUndefined();
});

it(`leaves nothing out while the list is searched, since what matched may be it`, () => {
    const found = findingWords(finding({ where: `web`, ref: `#12`, owes: `its agent gave up`, short: { subject: `test`, detail: `fails in web` }, outcome: { why: `I could not reproduce it.` } }), true);
    expect(found).toMatchObject({ short: undefined, place: `web · #12`, owes: `its agent gave up`, left: undefined });
    expect(findingWords(finding({ ref: `#12`, outcome: { step: STEP } }), true)).toMatchObject({ place: `#12`, left: { whole: STEP } });
});

it(`has the hover say what the row cut, where the title is the subject alone`, () => {
    const named = (title: string) => findingWords(finding({ title, short: { subject: `ChunkLoadError`, detail: `Loading chunk 412 failed` } })).title;
    expect(named(`ChunkLoadError`)).toBe(`ChunkLoadError: Loading chunk 412 failed`);
    expect(named(`Chunks fail to load`)).toBe(`Chunks fail to load`);
});

it.each([
    [`test:integration gets 401 from Stripe: the test key expired.`, `test:integration gets 401 from Stripe: the test key expired`],
    [`Delete the snapshots (the ones before November) on db-2. Or give it a bigger disk.`, `Delete the snapshots on db-2`],
])(`opens %p with %p`, (said, opening) => {
    expect(openingOf(said)).toBe(opening);
});
