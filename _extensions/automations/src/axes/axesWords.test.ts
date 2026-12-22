import { automationAxes, conditionWatchAxes, LOOP_AXES } from "@intentic/sandbox-contract/schemas/automation-axes";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { lastsWords, runsWords } from "./axesWords";

await registerExtensionMessages(extensionIdOf(manifest), messages);

// The other two axes in words, the same for a saved automation and for what a conversation armed on itself.

const saved = (fields: Partial<Automation>): Automation => ({ id: `a`, trigger: { kind: `schedule`, cron: `0 9 * * *` }, prompt: `p`, enabled: true, ...fields });

test(`what runs names a conversation by its title, an assistant by whose it is, and says the rest plainly`, () => {
    const titleOf = (id: string): string => (id === `c1` ? `Weekly review` : id);
    const assistantOf = (person: string): string => `The assistant of ${person}`;
    expect(runsWords(undefined, titleOf, assistantOf)).toBe(`A new agent`);
    expect(runsWords({ kind: `conversation`, conversationId: `c1` }, titleOf, assistantOf)).toBe(`Continues “Weekly review”`);
    expect(runsWords({ kind: `assistant`, member: `jo@acme.dev` }, titleOf, assistantOf)).toBe(`The assistant of jo@acme.dev`);
    expect(runsWords({ kind: `notify` }, titleOf, assistantOf)).toBe(`Notifies you`);
});

test(`how long: once, forever, until it fires, until done, and the latest it lasts`, () => {
    expect(lastsWords(automationAxes(saved({ trigger: { kind: `once`, at: 1 } })))).toBe(`Once`);
    expect(lastsWords(automationAxes(saved({})))).toBe(`Forever`);
    expect(lastsWords(automationAxes(saved({ until: `first-fire` })))).toBe(`Until it fires`);
    expect(lastsWords(LOOP_AXES)).toBe(`Until done`);
    expect(lastsWords(conditionWatchAxes({ deadlineAt: Date.UTC(2026, 11, 20, 9) }))).toMatch(/^Until it fires, or /u);
    expect(lastsWords(automationAxes(saved({ expiresAt: Date.UTC(2026, 11, 20, 9) })))).toMatch(/^Until (?!it)/u);
});
