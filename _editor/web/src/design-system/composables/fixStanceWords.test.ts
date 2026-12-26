import { fixStance } from "@intentic/sandbox-contract/state/fix-stance";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { fixStanceWords } from "@intentic/ui";
import { setLocale } from "@intentic/ui/i18n";

const NOTHING_ASKED: AgentSummary["attention"] = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const agent = (over: Partial<AgentSummary>): AgentSummary => ({
    id: `ci-fix-web-42`,
    status: `idle`,
    provider: `claude`,
    harness: `native`,
    attention: NOTHING_ASKED,
    updatedAt: 1_000,
    ...over,
});

beforeEach(async () => await setLocale(`pl`));
afterEach(async () => await setLocale(`en`));

test.each([
    [`working`, { status: `running` }, `Agent pracuje`],
    [`asking`, { status: `awaiting`, attention: { ...NOTHING_ASKED, question: true } }, `Pytanie do Ciebie`],
    [`done with nothing`, { status: `idle` }, `Bez zmian`],
] satisfies [string, Partial<AgentSummary>, string][])("an agent %s is said in the reader's language, not the contract's", (_case, over, label) => {
    const stance = fixStance(agent(over));
    expect(fixStanceWords(stance).label).toBe(label);
    expect(fixStanceWords(stance).hint).not.toBe(stance.hint);
});

test("an ending keeps the provider's own sentence and counts the files it left", () => {
    const { label, hint } = fixStanceWords(fixStance(agent({ status: `error`, failure: `the endpoint refused`, diff: { files: 2, insertions: 3, deletions: 1 } })));
    expect(label).toBe(`Agent zawiódł`);
    expect(hint).toContain(`the endpoint refused`);
    expect(hint).toContain(`Na jego gałęzi zostały 2 zmienione pliki.`);
});

test("a stance with no code, or one this app does not know, keeps the words it came with", () => {
    expect(fixStanceWords({ label: `Fixing`, hint: `An agent is on it.` })).toEqual({ label: `Fixing`, hint: `An agent is on it.` });
    expect(fixStanceWords({ said: `teleported`, label: `Teleported`, hint: `Gone.` })).toEqual({ label: `Teleported`, hint: `Gone.` });
});
