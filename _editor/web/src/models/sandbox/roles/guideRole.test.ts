import { AccessProfileSchema, agentsRunCommands } from "@intentic/sandbox-contract/schemas/access-profiles";
import { NOTHING_TO_SAY } from "@intentic/sandbox-contract/schemas/automation-target";
import { RoleSchema } from "@intentic/sandbox-contract/schemas/roles";
import { GUIDE_PROMPT, guideAccess, guideRole } from "./guideRole";

const role = guideRole(`Guide`, `Looks after one person.`, []);

test(`the role and its access are what the sandbox takes, clear of the names already there`, () => {
    expect(RoleSchema.parse(role)).toEqual(role);
    const access = guideAccess(role, [`pixel`], []);
    expect(AccessProfileSchema.parse(access)).toEqual(access);
    expect(access).toMatchObject({ roles: [`guide`], credentials: { capabilities: [`pixel`], secrets: [] } });
    expect(guideRole(`Guide`, `x`, [`guide`]).id).toBe(`guide-2`);
    expect(guideAccess(role, [], [`guide`]).id).toBe(`guide-2`);
});

// The daemon refuses to let a phone be managed while its user's agents run commands (phone-rules.ts), so a guide that
// did could not be given one.
test(`a person whose assistant wears it has no agents that run commands`, () => {
    const person = { tier: `guest`, agents: `home`, assistants: [role.id] } as const;
    expect(agentsRunCommands(person, [guideAccess(role, [], [])])).toBe(false);
    expect(agentsRunCommands(person, [])).toBe(true);
});

test(`its prompt names the phone's own tools and the one answer that sends nothing`, () => {
    for (const word of [`set_rules`, `close_apps`, `open_apps`, `later`, NOTHING_TO_SAY]) {
        expect(GUIDE_PROMPT).toContain(word);
    }
});
