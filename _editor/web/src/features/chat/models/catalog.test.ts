import { modeTableFor } from "./catalog";

// HOW MUCH AN AGENT DOES BEFORE ASKING, worded for where it runs. In a sandbox "Auto" is contained by the sandbox; on this
// computer nothing contains it, so the same three modes read as what they mean there.
describe(`the modes of a chat on this computer`, () => {
    const here = modeTableFor(true);
    const sandbox = modeTableFor(false);

    it(`names the default "Ask first"`, () => {
        expect(here.default.label).toBe(`Ask first`);
        expect(here.default.description).toBe(`Asks before anything its own settings don't already allow.`);
    });

    // Until 2026-12-22 it read "Accept edits" here and commands still asked, so no pick let an agent work unasked.
    it(`offers the sandbox's Auto under the same name, and says what it reaches here`, () => {
        expect(here.bypassPermissions.label).toBe(sandbox.bypassPermissions.label);
        expect(here.bypassPermissions.description).toBe(`Runs commands and edits files without asking. Kept for new chats.`);
        expect(here.bypassPermissions.description).not.toBe(sandbox.bypassPermissions.description);
    });

    it(`keeps Plan a plan`, () => {
        expect(here.plan.label).toBe(sandbox.plan.label);
        expect(here.plan.description).toBe(`Reads and proposes a plan. Changes nothing until you approve.`);
    });
});
