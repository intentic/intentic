import type { IntenticApi } from "@intentic/extension-api";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { unstubbed } from "@intentic/testing";
import { bindHost } from "./host.js";
import { messages } from "./i18n.js";
import { findingOf, findingsOf } from "./inboxSource.js";
import { manifest } from "./manifest.js";
import { type Finding, type FindingAgent, fixBase } from "./wire.js";

/* The findings as the Inbox's: whose move by the board's own rule (owed.ts), the tile's tone per row, whether a press may
   put an agent on one, and only what is a problem to act on now. */

await registerExtensionMessages(extensionIdOf(manifest), messages);

const HOUR = 60 * 60_000;
const NOW = 1_000 * HOUR;

// One of PostHog's: an error a minute old.
const finding = (overrides: Partial<Finding> = {}): Finding => ({
    id: `c:error:e`,
    connection: `c`,
    source: `error`,
    sourceId: `e`,
    kind: `web`,
    lane: `fix`,
    severity: `warning`,
    title: `TypeError`,
    summary: ``,
    since: NOW - 60_000,
    link: `https://us.posthog.com/project/1/error_tracking/e`,
    code: [],
    untrusted: {},
    actions: [`fix`],
    ...overrides,
});
const agent = (stance: FindingAgent[`stance`], ownerStep?: string): FindingAgent => ({ conversationId: `health-x`, attempt: 1, stance, label: stance, hint: ``, ownerStep });

// One a connected feed told: what runs is down.
const watched = (overrides: Partial<Finding> = {}): Finding =>
    finding({
        id: `ops-1`,
        connection: `platform`,
        source: `feed`,
        sourceId: `capacity`,
        kind: `feed`,
        severity: `critical`,
        title: `Out of machines`,
        summary: `50 of 50.`,
        since: 1,
        link: undefined,
        untrusted: { detail: `50 of 50.\nMore.` },
        hidden: false,
        actions: [`fix`, `hide`],
        ...overrides,
    });
const onOps = (overrides: Partial<FindingAgent>): FindingAgent => ({ conversationId: `ops-1`, attempt: 1, stance: `ended`, label: `Gave it back`, hint: ``, ...overrides });

const bindTier = (tier: ReturnType<IntenticApi[`sandbox`][`tier`]>) =>
    bindHost(unstubbed<IntenticApi>(`host`, { sandbox: unstubbed<IntenticApi[`sandbox`]>(`sandbox`, { tier: () => tier }) }));

test(`one nobody is on names the chat its agent would run in, as the sandbox is told of it, whoever told it`, () => {
    expect(findingOf(finding(), NOW).startsAs).toBe(fixBase(`c:error:e`));
    expect(findingOf(watched(), NOW).startsAs).toBe(`ops-1`);
    expect(findingOf(finding({ agent: agent(`ended`) }), NOW).startsAs).toBeUndefined();
});

describe(`PostHog's findings`, () => {
    test(`something critical nobody is on is danger; with an agent on it, it is the agent's move and takes no second press`, () => {
        expect(findingOf(finding({ severity: `critical` }), NOW)).toMatchObject({ facet: `posthog`, move: `you`, severity: `danger`, fix: { role: `product-health-fix`, loud: true } });
        const working = findingOf(finding({ severity: `critical`, agent: agent(`working`) }), NOW);
        expect(working).toMatchObject({ move: `agent`, severity: `warning`, agent: { stance: `working` } });
        expect(working.fix).toBeUndefined();
    });

    test(`a step the agent named is the reader's move, said whole with why, and a maintainer can have an agent take it`, () => {
        const left = finding({ agent: { ...agent(`ended`, `Add the URL in PostHog's settings.`), why: `The domain is new.` } });
        bindTier(`maintainer`);
        expect(findingOf(left, NOW)).toMatchObject({
            move: `you`,
            owes: `Add the URL in PostHog's settings.`,
            outcome: { step: `Add the URL in PostHog's settings.`, why: `The domain is new.` },
            agent: { stance: `needs-you`, label: `Your step` },
            fix: { label: `Have agent do it`, role: `product-health-fix` },
        });
        bindTier(`writer`);
        expect(findingOf(left, NOW).fix).toBeUndefined();
    });

    // 2026-12-30: the third agent on an outdated SDK found it replaced two days before, and the row stayed the owner's move.
    test(`one its agent found already fixed waits for PostHog, by the day it named, and is the reader's again after it`, () => {
        const already = (by: number) => finding({ source: `health`, severity: `critical`, agent: { ...agent(`ended`), clears: { at: NOW - 1, by }, why: `The SDK was replaced before.` } });
        expect(findingOf(already(NOW + 1), NOW)).toMatchObject({ move: `others`, clearing: true, severity: `info`, agent: { stance: `waiting`, label: `Nothing to do` }, outcome: { why: `The SDK was replaced before.` }, fix: undefined });
        expect(findingOf(already(NOW), NOW)).toMatchObject({ move: `you`, clearing: undefined, severity: `danger`, agent: { stance: `ended`, label: `Still happening` } });
        bindTier(`maintainer`);
        const error = finding({ actions: [`fix`, `resolve`], agent: { ...agent(`ended`), clears: { at: NOW - 1 } } });
        expect(findingOf(error, NOW)).toMatchObject({ move: `you`, done: { label: `Mark fixed` } });
    });

    test(`an agent that came back with nothing says why, and the press carries on from it`, () => {
        expect(findingOf(finding({ agent: { ...agent(`ended`), why: `I could not reproduce it.` } }), NOW)).toMatchObject({ move: `you`, outcome: { why: `I could not reproduce it.` }, fix: { label: `Fix with agent`, attempt: { continuable: true } } });
    });

    test(`a landed fix PostHog sees for itself says when it clears; one it never closes gets the press that does, for a maintainer`, () => {
        const landed = { ...agent(`landed`), landedAt: NOW - 1 };
        bindTier(`maintainer`);
        expect(findingOf(finding({ source: `health`, agent: landed }), NOW)).toMatchObject({
            move: `others`,
            clearing: true,
            owes: `clears within a week of going live`,
            since: NOW - 1,
            fix: undefined,
            done: undefined,
        });
        const error = finding({ agent: landed, actions: [`fix`, `resolve`] });
        expect(findingOf(error, NOW)).toMatchObject({ move: `you`, owes: `mark it fixed once it is live`, done: { label: `Mark fixed` }, fix: undefined });
        bindTier(`writer`);
        expect(findingOf(error, NOW).done).toBeUndefined();
    });
});

describe(`what a check or a feed told`, () => {
    test(`is the reader's until an agent works on it, and again when it stops`, () => {
        bindTier(`writer`);
        expect(findingOf(watched(), NOW)).toMatchObject({ facet: `operations`, move: `you`, owes: `50 of 50.`, severity: `danger`, where: undefined, fix: { label: `Investigate`, role: `operations-fix`, loud: true } });
        expect(findingOf(watched({ severity: `warning` }), NOW)).toMatchObject({ severity: `warning`, fix: { loud: false } });
        expect(findingOf(watched({ agent: onOps({ stance: `working` }) }), NOW)).toMatchObject({ move: `agent`, fix: undefined });
        expect(findingOf(watched({ agent: onOps({ stance: `ended` }) }), NOW)).toMatchObject({ move: `you`, fix: { attempt: { continuable: true } } });
    });

    test(`asks nobody for a step while an agent is at it`, () => {
        bindTier(`owner`);
        expect(findingOf(watched({ agent: onOps({ stance: `working`, ownerStep: `Raise the limit.` }) }), NOW)).toMatchObject({ move: `agent`, outcome: undefined, fix: undefined });
    });

    // 2026-12-30: the website's build stopped twice in two days for one reason, and a second agent was sent to find it again.
    test(`starts what went wrong before from the step it was left with then, until an agent is on it`, () => {
        const before = { conversationId: `ops-0`, step: `Press Run on site-publish.`, why: `The build minutes are spent.`, at: NOW - HOUR };
        bindTier(`maintainer`);
        expect(findingOf(watched({ before }), NOW)).toMatchObject({ move: `you`, outcome: { step: `Press Run on site-publish.`, why: `The build minutes are spent.` }, agent: { conversationId: `ops-0`, label: `Last time` }, fix: { label: `Have agent do it` } });
        bindTier(`writer`);
        expect(findingOf(watched({ before }), NOW).fix).toMatchObject({ label: `Investigate` });
    });

    test(`says where a check looked by the site it read, its name being what the problem is called`, () => {
        const check = watched({ source: `check`, connection: `Status page`, title: `Status page` });
        expect(findingOf(check, NOW).where).toBeUndefined();
        expect(findingOf({ ...check, link: `https://status.acme.dev/health` }, NOW).where).toBe(`status.acme.dev`);
    });

    test(`says what takes it away once its fix landed, asks nobody meanwhile, and hands it back a day later`, () => {
        const landed = (hoursAgo: number, source: Finding[`source`] = `check`) => watched({ source, agent: onOps({ stance: `landed`, landedAt: NOW - hoursAgo * HOUR }) });
        expect(findingOf(landed(2), NOW)).toMatchObject({ move: `others`, clearing: true, owes: `clears when the check passes`, severity: `info`, since: NOW - 2 * HOUR, agent: { stance: `landed` }, fix: undefined });
        expect(findingOf(landed(2, `feed`), NOW).owes).toBe(`clears when it is no longer reported`);
        expect(findingOf(landed(25), NOW)).toMatchObject({ move: `you`, clearing: undefined, owes: `50 of 50.`, severity: `danger`, agent: { stance: `ended`, label: `Still happening` }, fix: { role: `operations-fix` } });
    });
});

test(`leaves out decisions, setup advice, quiet alerts and anything put away`, () => {
    const all = [
        finding({ id: `fix` }),
        finding({ id: `decide`, lane: `decide` }),
        finding({ id: `setup`, lane: `setup`, source: `setup` }),
        finding({ id: `watch`, lane: `watch`, source: `alert` }),
        finding({ id: `snoozed`, snoozedUntil: NOW + 1 }),
        watched({ id: `hidden`, hidden: true }),
        finding({ id: `working`, agent: agent(`working`) }),
        watched(),
    ];
    expect(findingsOf(all, NOW).map((entry) => entry.id)).toEqual([`fix`, `working`, `ops-1`]);
});

test(`names what told a finding only where another could have`, () => {
    const where = (all: readonly Finding[], ...kinds: readonly (`check` | `feed`)[]) => findingsOf(all, NOW, kinds.map((kind) => ({ kind }))).map((entry) => entry.where);
    expect(where([finding(), watched()], `feed`, `check`)).toEqual([undefined, undefined]);
    expect(where([watched()], `feed`, `feed`)).toEqual([`platform`]);
    expect(where([finding(), finding({ id: `d`, connection: `d` })])).toEqual([`c`, `d`]);
});

// 2027-01-01: a feed's "25 of 29 new people stopped before getting anything done in a sandbox that was up" was two lines of the board.
describe(`its short form`, () => {
    const shortOf = (each: Finding) => findingOf(each, NOW).short;

    test.each<[string, Finding, ReturnType<typeof shortOf>]>([
        [`an error, by its type`, finding({ summary: `Loading chunk 412 failed.` }), { subject: `TypeError`, detail: `Loading chunk 412 failed.` }],
        [`an alert, by its insight`, finding({ source: `alert`, title: `Signups below 10` }), { subject: `Signups below 10`, detail: `firing` }],
        [`an SDK behind its releases`, finding({ source: `health`, title: `web SDK is outdated` }), { subject: `web SDK`, detail: `outdated` }],
        [`a check, by its name`, watched({ source: `check`, title: `Checkout`, summary: `Answered HTTP 502` }), { subject: `Checkout`, detail: `Answered HTTP 502` }],
        [`what its feed named`, watched({ short: { subject: `New people`, detail: `25 of 29 stopped` } }), { subject: `New people`, detail: `25 of 29 stopped` }],
    ])(`%s`, (_, each, short) => {
        expect(shortOf(each)).toEqual(short);
    });

    test(`is none for a title in somebody's own words`, () => {
        for (const each of [finding(), watched(), finding({ source: `report`, title: `Apple Pay does nothing on Safari` }), finding({ source: `health`, title: `No authorized URLs configured` })]) {
            expect(shortOf(each)).toBeUndefined();
        }
    });

    test(`says a time a check read as a person would, in the line too`, () => {
        const { short, owes } = findingOf(watched({ source: `check`, title: `Website build`, summary: `buildId is 2026-12-29T20:31:04.000Z, too long ago` }), NOW);
        expect(short?.detail).toMatch(/^buildId is Dec 29, .*, too long ago$/u);
        expect(owes).toBe(short?.detail);
    });
});

test(`dates a finding beside its title, and not again in its line`, () => {
    expect(findingOf(finding({ summary: `Loading chunk 412 failed.`, impact: { occurrences: 642, users: 211 } }), NOW)).toMatchObject({ owes: `642 times · 211 users`, since: NOW - 60_000, ref: undefined });
    const health = finding({ source: `health`, title: `No authorized URLs configured`, summary: `No authorized URLs configured. Some filters fail.` });
    expect(findingOf(health, NOW)).toMatchObject({ owes: `Some filters fail.`, ref: `Health check` });
});
