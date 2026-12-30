import type { IntenticApi } from "@intentic/extension-api";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { unstubbed } from "@intentic/testing";
import { bindHost } from "./host.js";
import { messages } from "./i18n.js";
import { findingOf } from "./inboxSource.js";
import { manifest } from "./manifest.js";
import { owesReader } from "./owed.js";
import type { Problem, ProblemAgent } from "./wire.js";

await registerExtensionMessages(extensionIdOf(manifest), messages);

const HOUR = 60 * 60_000;
const NOW = 1_000 * HOUR;

/* An open problem as the Inbox's row: whose move it is, and whether a press may put an agent on it. */

const problem = (rest: Partial<Problem> = {}): Problem => ({ id: `ops-1`, where: `platform`, from: `feed`, severity: `danger`, title: `Out of machines`, detail: `50 of 50.\nMore.`, since: 1, hidden: false, ...rest });
const agent = (rest: Partial<ProblemAgent>): ProblemAgent => ({ conversationId: `ops-1`, stance: `ended`, label: `Gave it back`, hint: ``, ...rest });

it(`is the reader's until an agent works on it, and again when it stops`, () => {
    expect(findingOf(problem(), NOW)).toMatchObject({ facet: `operations`, move: `you`, owes: `50 of 50.`, severity: `danger`, where: `platform`, fix: { role: `operations-fix`, loud: true } });
    expect(findingOf(problem({ agent: agent({ stance: `working` }) }), NOW)).toMatchObject({ move: `agent`, fix: undefined });
    expect(findingOf(problem({ agent: agent({ stance: `ended` }) }), NOW)).toMatchObject({ move: `you`, fix: { attempt: { continuable: true } } });
});

const bindTier = (tier: ReturnType<IntenticApi[`sandbox`][`tier`]>) =>
    bindHost(unstubbed<IntenticApi>(`host`, { sandbox: unstubbed<IntenticApi[`sandbox`]>(`sandbox`, { tier: () => tier }) }));

it(`says the step an agent left for the owner and why, and lets a maintainer have an agent take it`, () => {
    const left = problem({ agent: agent({ ownerStep: `Raise the limit.`, why: `It is full.` }) });
    bindTier(`owner`);
    expect(findingOf(left, NOW)).toMatchObject({ move: `you`, owes: `Raise the limit.`, outcome: { step: `Raise the limit.`, why: `It is full.` }, agent: { stance: `needs-you`, label: `Your step` }, fix: { label: `Have agent do it` } });
    // An agent already at it is not asked twice.
    expect(findingOf(problem({ agent: agent({ stance: `working`, ownerStep: `Raise the limit.` }) }), NOW)).toMatchObject({ move: `agent`, outcome: undefined, fix: undefined });
    bindTier(`collaborator`);
    expect(findingOf(left, NOW).fix).toBeUndefined();
});

// 2026-12-30: the website's build stopped twice in two days for one reason, and a second agent was sent to find it again.
it(`starts what went wrong before from the step it was left with then, until an agent is on it`, () => {
    const before = { conversationId: `ops-0`, step: `Press Run on site-publish.`, why: `The build minutes are spent.`, at: NOW - HOUR };
    bindTier(`maintainer`);
    expect(findingOf(problem({ before }), NOW)).toMatchObject({ move: `you`, outcome: { step: `Press Run on site-publish.`, why: `The build minutes are spent.` }, agent: { conversationId: `ops-0`, label: `Last time` }, fix: { label: `Have agent do it` } });
    bindTier(`writer`);
    expect(findingOf(problem({ before }), NOW).fix).toMatchObject({ label: `Investigate` });
});

it(`waits where its agent found nothing left to do, and hands it back once the day it named is over`, () => {
    const clears = (by: number) => problem({ agent: agent({ clears: { at: NOW - HOUR, by }, why: `It was renewed at noon.` }) });
    expect(findingOf(clears(NOW + HOUR), NOW)).toMatchObject({ move: `others`, clearing: true, severity: `info`, agent: { stance: `waiting`, label: `Nothing to do` }, outcome: { why: `It was renewed at noon.` }, fix: undefined });
    expect(findingOf(clears(NOW), NOW)).toMatchObject({ move: `you`, clearing: undefined, agent: { stance: `ended`, label: `Still failing` }, fix: { label: `Investigate` } });
});

it(`says why an agent came back with nothing`, () => {
    expect(findingOf(problem({ agent: agent({ why: `The log is rotated away.` }) }), NOW)).toMatchObject({ move: `you`, owes: `50 of 50.`, outcome: { why: `The log is rotated away.` }, fix: { attempt: { continuable: true } } });
    expect(findingOf(problem({ agent: agent({ failure: `no capacity` }) }), NOW).outcome).toEqual({ step: undefined, why: `no capacity` });
});

it(`names a check once when it is what the problem is called`, () => {
    expect(findingOf(problem({ where: `Status page`, title: `Status page` }), NOW).where).toBeUndefined();
});

it(`says what takes a problem away once its fix landed, asks nobody meanwhile, and hands it back a day later`, () => {
    const landed = (hoursAgo: number, from: Problem["from"] = `check`) => problem({ from, agent: agent({ stance: `landed`, landedAt: NOW - hoursAgo * HOUR }) });
    expect(findingOf(landed(2), NOW)).toMatchObject({ move: `others`, clearing: true, owes: `clears when the check passes`, severity: `info`, since: NOW - 2 * HOUR, agent: { stance: `landed` }, fix: undefined });
    expect(findingOf(landed(2, `feed`), NOW).owes).toBe(`clears when it is no longer reported`);
    expect(owesReader(landed(2), NOW)).toBe(false);
    expect(findingOf(landed(25), NOW)).toMatchObject({ move: `you`, clearing: undefined, owes: `50 of 50.`, severity: `danger`, agent: { stance: `ended`, label: `Still failing` }, fix: { role: `operations-fix` } });
});
