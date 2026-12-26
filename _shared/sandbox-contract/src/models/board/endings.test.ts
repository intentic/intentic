import type { Reader } from "../../schemas/agent-people.js";
import { answersTo, type AnswersTo, endingHeard, type OpenedFacts } from "./endings.js";

const ADA: Reader = { email: `ada@example.com`, operates: true };
const BOB: Reader = { email: `bob@example.com`, operates: true };
const here = (id: string): boolean => id !== `gone`;
// Each names Ada, as a conversation working for her does, whoever opened it.
const opened = (over: Partial<OpenedFacts>): OpenedFacts & { readonly owner: { readonly email: string } } => ({
    id: `quiet-owl-1a2b`,
    startedBy: `ada@example.com`,
    owner: { email: `ada@example.com` },
    ...over,
});

it.each<[string, Partial<OpenedFacts>, AnswersTo]>([
    [`a conversation a person sent`, {}, `reader`],
    [`one a program opened with a token`, { startedBy: `token:deploy-bot` }, `reader`],
    [`a subagent's`, { startedBy: `agent:parent` }, `agent`],
    [`a subagent's whose parent is gone`, { startedBy: `agent:gone` }, `reader`],
    [`a review the reader opened on a card`, { startedBy: `agent:parent`, fresh: { of: `parent` } }, `reader`],
    [`a review an agent opened on its own subagent`, { startedBy: `agent:sub`, fresh: { of: `sub`, by: `parent` } }, `agent`],
    // An extension's run names the person it runs for and carries no automation: main's CI repair rang as theirs.
    [`an extension's run`, { extension: { id: `intentic.pipelines`, job: `pipeline-repair` } }, `run`],
    [`an automation's run`, { startedBy: undefined, origin: { automationId: `nightly` } }, `run`],
    [`an automation's run from before runs named their automation`, { id: `a-nightly-mvn5x1jtu`, startedBy: undefined }, `run`],
    [`a workflow's step`, { workflow: { runId: `r1` } }, `workflow`],
])(`%s answers to whoever waits on it`, (_name, over, to) => {
    const card = opened(over);
    expect(answersTo(card, here)).toBe(to);
    expect(endingHeard(card, ADA, here)).toBe(to === `reader`);
    expect(endingHeard(card, BOB, here)).toBe(false);
});
