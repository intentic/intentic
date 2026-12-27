import type { Member } from "@intentic/sandbox-contract/schemas/members";
import { talksTo } from "./roleTalkers";

const person = (row: Partial<Member>): Member => ({ email: `sam@acme.dev`, tier: `collaborator`, ...row }) as Member;
const owen = { id: `owen`, startIn: `web/site` };

describe(`who may talk to a role`, () => {
    it(`takes someone holding the whole workspace, and only those folders' people besides`, () => {
        expect(talksTo(person({}), owen)).toBe(true);
        expect(talksTo(person({ areas: [`web/`] }), owen)).toBe(true);
        expect(talksTo(person({ areas: [`support/`] }), owen)).toBe(false);
        expect(talksTo(person({ areas: [`web/site/`] }), { id: `owen`, startIn: undefined })).toBe(false);
    });

    it(`leaves out someone who runs no conversations, and a chat given other assistants`, () => {
        expect(talksTo(person({ agents: `off` }), owen)).toBe(false);
        expect(talksTo(person({ tier: `guest`, agents: `chat`, areas: [`web/site/`], assistants: [`maya`] }), owen)).toBe(false);
        expect(talksTo(person({ tier: `guest`, agents: `chat`, areas: [`web/site/`], assistants: [`owen`] }), owen)).toBe(true);
    });

    it(`counts a home-only person only where this is the assistant they were given`, () => {
        expect(talksTo(person({ tier: `guest`, agents: `home` }), owen)).toBe(false);
        expect(talksTo(person({ tier: `guest`, agents: `home`, assistants: [`owen`] }), owen)).toBe(true);
    });
});
