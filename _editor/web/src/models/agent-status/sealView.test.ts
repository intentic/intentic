import type { SealOpen, SealView } from "@intentic/sandbox-contract/schemas/seal";
import { agentDisplayTitle } from "./agentStatus-meta";
import { isOpener, openingsOf, openingStanding, pillOffered, readOnlyUntil, readsAsReader, sealedTitle, sealLabel } from "./sealView";

const OLA = { email: `ola@acme.dev`, name: `Ola Nordmann` };
const JO = { email: `jo@acme.dev`, name: `  ` };
const ME = { email: `me@acme.dev` };

it(`never says a sealed conversation's title or unsent words`, () => {
    expect(agentDisplayTitle({ title: `The layoffs`, status: `idle`, seal: { sealed: true } }, `about the layoffs`)).toBe(sealedTitle());
    expect(agentDisplayTitle({ title: `The layoffs`, status: `idle`, seal: { via: `reader` } })).toBe(`The layoffs`);
});

it(`is read-only until its end only for someone let in for a while, and theirs to share only for a reader`, () => {
    const seals: SealView[] = [{ via: `grant`, until: 50 }, { via: `open`, until: 70 }, { via: `reader`, until: 70 }, { sealed: true }];
    expect(seals.map((seal) => readOnlyUntil({ seal }))).toEqual([50, 70, undefined, undefined]);
    expect(seals.map((seal) => readsAsReader({ seal }))).toEqual([false, false, true, false]);
});

it(`says who else reads it, and offers the pill where something new can be private`, () => {
    const label = (...readers: SealView["readers"] & object) => sealLabel({ via: `reader`, readers }, `ME@acme.dev`);
    expect([sealLabel(undefined, ME.email), label(ME), label(ME, OLA), label(ME, JO), label(ME, OLA, JO)]).toEqual([
        `Shared`, `Private · only you`, `Private · you and Ola`, `Private · you and jo`, `Private · you and 2 others`,
    ]);
    expect([pillOffered({ mode: `everyone` }, undefined), pillOffered({ mode: `everyone` }, { via: `reader` }), pillOffered({ mode: `chooses` }, undefined), pillOffered(undefined, undefined)]).toEqual([false, true, true, false]);
});

it(`reads each opening by where it stands, newest first, and knows its own opener`, () => {
    const opening = (over: Partial<SealOpen>): SealOpen => ({ id: `o`, email: OLA.email, at: 1, until: 2, reason: `the main line is red`, ...over });
    const opens = [opening({}), opening({ at: 3, refusedBy: { email: ME.email, at: 4 }, pending: true }), opening({ at: 5, pending: true })];
    expect(openingsOf({ opens }).map(openingStanding)).toEqual([`pending`, `refused`, `opened`]);
    expect([isOpener(opens[0], `OLA@acme.dev`), isOpener(opens[0], ME.email), isOpener(undefined, undefined)]).toEqual([true, false, false]);
});
