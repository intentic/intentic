import type { Ask, AskSource } from "@intentic/extension-api";
import type { AccessRequest } from "@intentic/sandbox-contract/schemas/members";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { asksClaim, askSources, asksOf, registerAskSource } from "./askSources";
import {
    accessItem,
    askOrder,
    askSections,
    asksBadgeOf,
    chatItem,
    extensionItem,
    facetTallies,
    needItem,
    nextAfter,
    wakeItem,
    type AskItem,
} from "./asksList";

// The Asks page's one list: what waits on a person from every source, filtered by kind, ordered by what stops an agent,
// and counted on its tile only where no other tile already counts it (docs/architecture/needs.md, "Asks").

const need = (id: string, over: Partial<Need> = {}): Need => ({
    id,
    conversationId: `c-${id}`,
    subject: { kind: `secret`, name: `STRIPE_KEY` },
    title: `Paste STRIPE_KEY`,
    status: `open`,
    createdAt: 10,
    updatedAt: 10,
    ...over,
});

const request = (email: string, at: number): AccessRequest => ({ email, at, want: `maintainer`, place: `Secrets` });

const sourceOf = (asks: readonly Ask[], view = `approvals`): AskSource => ({ view, asks: () => asks, open: () => undefined });

const extensionAsk = (id: string, over: Partial<Ask> = {}): AskItem =>
    extensionItem(
        { owner: `intentic.approvals`, source: sourceOf([]) },
        { id, facet: `actions`, kind: `Post`, title: `Release notes`, since: 20, ...over },
    );

describe(`a line per ask`, () => {
    it(`files each need under what it asks for`, () => {
        expect(
            [need(`a`), need(`b`, { subject: { kind: `host-power`, device: `omen`, findings: [] } })].map(
                (entry) => needItem(entry, undefined).facet,
            ),
        ).toEqual([`connections`, `sandbox`]);
    });

    it(`says an agent is stopped on a need only while its conversation runs nothing and nobody said yes`, () => {
        const idle = { title: `Billing`, running: false };
        expect(needItem(need(`a`), idle).group).toBe(`blocking`);
        expect(needItem(need(`a`), { ...idle, running: true }).group).toBe(`waiting`);
        expect(needItem(need(`a`, { status: `working` }), idle).group).toBe(`waiting`);
        // A need whose conversation is not listed has nobody standing still on it here.
        expect(needItem(need(`a`), undefined).group).toBe(`waiting`);
    });

    it(`lists a parked turn under questions, stopped until it is answered`, () => {
        expect(chatItem({ id: `t`, title: `Refactor`, since: 3 }, `plan`)).toMatchObject({
            key: `chat:t`,
            facet: `questions`,
            group: `blocking`,
            icon: `list-check`,
        });
    });

    it(`keeps an extension's glyph only when the host has it`, () => {
        expect(extensionAsk(`a`, { icon: `send` }).icon).toBe(`send`);
        expect(extensionAsk(`a`, { icon: `no-such-glyph` }).icon).toBe(`check-square`);
    });
});

describe(`the order`, () => {
    it(`leads with what stops an agent, then what broke, then what waited longest`, () => {
        const items = [
            extensionAsk(`late`, { since: 50 }),
            extensionAsk(`broken`, { since: 60, broken: true }),
            needItem(need(`n`, { createdAt: 5 }), { title: `Billing`, running: false }),
            accessItem(request(`ann@example.com`, 1), `Maintainer`),
            extensionAsk(`undated`, { since: undefined }),
        ];
        expect(askSections(items).map((section) => [section.group, section.items.map((item) => item.key)])).toEqual([
            [`blocking`, [`need:n`]],
            [
                `waiting`,
                [
                    `ext:intentic.approvals:approvals:broken`,
                    `access:ann@example.com`,
                    `ext:intentic.approvals:approvals:late`,
                    `ext:intentic.approvals:approvals:undated`,
                ],
            ],
        ]);
    });

    it(`opens the next line once the open one is answered, else the one before, else nothing`, () => {
        const before = askOrder([extensionAsk(`a`, { since: 1 }), extensionAsk(`b`, { since: 2 }), extensionAsk(`c`, { since: 3 })]);
        const key = (id: string): string => `ext:intentic.approvals:approvals:${id}`;
        expect(
            nextAfter(
                before,
                before.filter((item) => item.key !== key(`b`)),
                key(`b`),
            ),
        ).toBe(key(`c`));
        expect(nextAfter(before, before.slice(0, 2), key(`c`))).toBe(key(`b`));
        expect(nextAfter(before, [], key(`a`))).toBeUndefined();
    });
});

describe(`the filters and the tile`, () => {
    it(`tallies only the kinds that hold something, in the page's order`, () => {
        const items = [
            extensionAsk(`a`, { broken: true }),
            needItem(need(`n`), { title: `Billing`, running: false }),
            accessItem(request(`ann@example.com`, 1), `Maintainer`),
        ];
        expect(facetTallies(items)).toEqual([
            { facet: `connections`, total: 1, blocking: true, broken: false },
            { facet: `actions`, total: 1, blocking: false, broken: true },
            { facet: `people`, total: 1, blocking: false, broken: false },
        ]);
    });

    /* COUNTED ONCE: a wait another tile already counts is listed here and never counted twice (needs.md, 2026-10-12). */
    it(`counts only what no other tile counts, and turns danger while one of those broke`, () => {
        const words = (count: number): string => `${count} waiting`;
        const conversations = [
            needItem(need(`n`), undefined),
            chatItem({ id: `t`, title: `Refactor`, since: 3 }, `question`),
            wakeItem({ id: `w`, automationId: `nightly`, createdAt: 1 }),
        ];
        expect(asksBadgeOf(conversations, words)).toBeUndefined();
        expect(asksBadgeOf([...conversations, accessItem(request(`ann@example.com`, 1), `Maintainer`), extensionAsk(`a`)], words)).toEqual({
            count: 2,
            tone: `info`,
            tooltip: `2 waiting`,
        });
        expect(asksBadgeOf([extensionAsk(`a`, { broken: true })], words)?.tone).toBe(`danger`);
    });
});

describe(`extension sources`, () => {
    it(`replaces one view's source when it registers again, hides that view from the rail, and leaves with its disposal`, () => {
        const first = registerAskSource(`intentic.approvals`, sourceOf([{ id: `a`, facet: `actions`, kind: `Post`, title: `One` }]));
        const second = registerAskSource(`intentic.approvals`, sourceOf([{ id: `b`, facet: `actions`, kind: `Post`, title: `Two` }]));
        expect(askSources().flatMap((entry) => asksOf(entry).map((ask) => ask.id))).toEqual([`b`]);
        expect(asksClaim(`intentic.approvals`, `approvals`)).toBe(true);
        expect(asksClaim(`intentic.other`, `approvals`)).toBe(false);
        first.dispose();
        second.dispose();
        expect(askSources()).toEqual([]);
        expect(asksClaim(`intentic.approvals`, `approvals`)).toBe(false);
    });

    it(`lists nothing from a source whose read throws, rather than taking the page down`, () => {
        const said = jest.spyOn(console, `error`).mockImplementation(() => undefined);
        const broken = registerAskSource(`intentic.flaky`, {
            view: `flaky`,
            asks: () => {
                throw new Error(`boom`);
            },
            open: () => undefined,
        });
        expect(askSources().flatMap(asksOf)).toEqual([]);
        expect(said).toHaveBeenCalledTimes(1);
        broken.dispose();
        said.mockRestore();
    });
});
