import type { Member } from "@intentic/sandbox-contract/schemas/members";
import { areasReaching, talksTo } from "./roleTalkers";

const AREAS = [
    { id: `site`, label: `Marketing site`, folders: [`web/site`] },
    { id: `support`, folders: [`support`] },
];
const person = (row: Partial<Member>): Member => ({ email: `sam@acme.dev`, tier: `collaborator`, ...row }) as Member;
const owen = { id: `owen`, startIn: `web/site` };

describe(`who may talk to a role`, () => {
    it(`is handed over by the areas covering where it starts, and by none at the workspace root`, () => {
        expect(areasReaching(`web/site/blog`, AREAS).map((area) => area.id)).toEqual([`site`]);
        expect(areasReaching(undefined, AREAS)).toEqual([]);
    });

    it(`takes someone holding the whole workspace, and only those folders' people besides`, () => {
        expect(talksTo(person({}), owen, AREAS)).toBe(true);
        expect(talksTo(person({ areas: [`site`] }), owen, AREAS)).toBe(true);
        expect(talksTo(person({ areas: [`support`] }), owen, AREAS)).toBe(false);
        expect(talksTo(person({ areas: [`site`] }), { id: `owen`, startIn: undefined }, AREAS)).toBe(false);
    });

    it(`leaves out someone who runs no conversations, and a chat given other assistants`, () => {
        expect(talksTo(person({ agents: `off` }), owen, AREAS)).toBe(false);
        expect(talksTo(person({ tier: `guest`, agents: `chat`, areas: [`site`], assistants: [`maya`] }), owen, AREAS)).toBe(false);
        expect(talksTo(person({ tier: `guest`, agents: `chat`, areas: [`site`], assistants: [`owen`] }), owen, AREAS)).toBe(true);
    });

    it(`counts a home-only person only where this is the assistant they were given`, () => {
        expect(talksTo(person({ tier: `guest`, agents: `home` }), owen, AREAS)).toBe(false);
        expect(talksTo(person({ tier: `guest`, agents: `home`, assistants: [`owen`] }), owen, AREAS)).toBe(true);
    });
});
