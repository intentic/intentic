import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { AppBrowser, Look, Tab } from "../browser/app.js";
import { type AskingTurn, Consent, type Question } from "../browser/consent.js";
import { createRun } from "../run.js";

// What a yes covers and for how long, with the person played by the test and the app standing by.

const SITE = `https://github.com`;
const TAB: Tab = { id: 7, url: `${SITE}/intentic`, site: SITE, title: `Intentic`, loading: false, agent: true };
const look = (sites: Look[`sites`] = {}): Look => ({ paused: false, sites, tabs: [TAB] });
const CLICK: Question = { site: SITE, need: `act`, deed: { kind: `click`, what: `Star` }, about: TAB.url };

type Answer = Omit<Extract<AgentReply, { kind: `permission` }>, `kind` | `requestId`>;
type Card = Extract<AgentEvent, { kind: `permission` }>;

const person = (answers: (Answer | undefined)[], patienceMs = 5_000) => {
    const cards: Card[] = [];
    const kept: string[] = [];
    let stopped = 0;
    const turn = (id = `run-1`): AskingTurn => {
        const run = createRun(id, `otter-k7mq`, []);
        return {
            run: {
                ...run,
                publish: (event) => {
                    run.publish(event);
                    if (event.kind !== `permission`) {
                        return;
                    }
                    cards.push(event);
                    const answer = answers.shift();
                    if (answer !== undefined) {
                        run.resolve({ kind: `permission`, requestId: event.requestId, ...answer });
                    }
                },
            },
            stop: () => {
                stopped += 1;
            },
        };
    };
    // allow(type-assertion): consent asks the app for one thing alone, to keep a yes
    const app = { allow: async (site: string, mode: string) => void kept.push(`${mode} ${site}`) } as Partial<AppBrowser> as AppBrowser;
    return { consent: new Consent(app, () => patienceMs), turn, cards, kept, stops: () => stopped };
};

const words = (asked: Promise<unknown>): Promise<string> =>
    asked.then(
        () => `yes`,
        (error: Error) => error.message,
    );

describe(`a site the person has not said yes to`, () => {
    it(`asks once for a page, and again when the tab goes to another`, async () => {
        const { consent, turn, cards } = person([{ decision: `once` }, { decision: `once` }]);
        const now = turn();
        expect(await consent.read(now, look(), TAB)).toBe(SITE);
        expect(await consent.read(now, look(), { ...TAB, url: `${TAB.url}#readme` })).toBe(SITE);
        expect(cards).toHaveLength(1);
        expect(cards[0]).toMatchObject({
            title: `Read github.com in your browser`,
            description: TAB.url,
            alwaysLabel: expect.any(String),
            keepLabel: expect.any(String),
        });
        await consent.read(now, look(), { ...TAB, url: `${SITE}/settings` });
        expect(cards).toHaveLength(2);
    });

    it(`takes a yes for the conversation, and one to act for one to read as well`, async () => {
        const { consent, turn, cards, kept } = person([{ decision: `always` }]);
        await consent.ask(turn(), CLICK);
        expect([consent.covers(look(), SITE, `act`), consent.covers(look(), SITE, `read`)]).toEqual([true, true]);
        expect(consent.covers(look(), `https://gist.github.com`, `read`)).toBe(false);
        expect([cards.length, kept]).toEqual([1, []]);
    });

    it(`has the browser keep a yes for good`, async () => {
        const { consent, turn, kept } = person([{ decision: `always`, keep: true }]);
        await consent.read(turn(), look(), TAB);
        expect(kept).toEqual([`read ${SITE}`]);
        expect(consent.covers(look(), SITE, `act`)).toBe(false);
    });

    it(`does not ask what the browser already allows`, () => {
        const { consent } = person([]);
        expect(consent.covers(look({ [SITE]: `read` }), SITE, `read`)).toBe(true);
        expect(consent.covers(look({ [SITE]: `read` }), SITE, `act`)).toBe(false);
        expect(consent.covers(look({ [SITE]: `act` }), SITE, `read`)).toBe(true);
    });

    it(`never lets a yes to one risky click stand for the next`, async () => {
        const { consent, turn, cards } = person([{ decision: `always` }, { decision: `once` }]);
        const pay: Question = { ...CLICK, deed: { kind: `click`, what: `Pay` }, everyTime: true };
        const now = turn();
        await consent.ask(now, pay);
        await consent.ask(now, pay);
        expect(cards).toHaveLength(2);
        expect(cards[0]).toMatchObject({ alwaysAsks: true });
        expect([cards[0]?.alwaysLabel, cards[0]?.keepLabel]).toEqual([undefined, undefined]);
        expect(consent.covers(look(), SITE, `act`)).toBe(false);
    });
});

describe(`a no`, () => {
    it(`lets the turn go on where the person skipped it, and is not asked again in that turn`, async () => {
        const { consent, turn, cards, stops } = person([{ decision: `deny`, feedback: `go on` }, { decision: `once` }]);
        const now = turn();
        expect(await words(consent.ask(now, CLICK))).toContain(`The person said no`);
        expect(await words(consent.ask(now, CLICK))).toContain(`already said no`);
        expect([cards.length, stops()]).toEqual([1, 0]);
        // The next turn is the person's next word: it may ask again.
        expect(await words(consent.ask(turn(`run-2`), CLICK))).toBe(`yes`);
    });

    it(`ends the turn where the person stopped it`, async () => {
        const { consent, turn, stops } = person([{ decision: `deny` }]);
        expect(await words(consent.ask(turn(), CLICK))).toContain(`The person said no`);
        expect(stops()).toBe(1);
    });
});

describe(`a person who takes their time`, () => {
    it(`leaves the card up when the call must answer, and gives the next call its answer`, async () => {
        const { consent, turn, cards } = person([undefined], 10);
        const now = turn();
        expect(await words(consent.ask(now, CLICK))).toContain(`has not answered yet`);
        now.run.resolve({ kind: `permission`, requestId: cards[0]?.requestId ?? ``, decision: `once` });
        expect(await words(consent.ask(now, CLICK))).toBe(`yes`);
        expect(cards).toHaveLength(1);
        // That yes is spent.
        expect(await words(consent.ask(now, CLICK))).toContain(`has not answered yet`);
        expect(cards).toHaveLength(2);
    });

    it(`gives two calls that ask to do the same thing one yes between them`, async () => {
        const { consent, turn, cards } = person([undefined, { decision: `deny`, feedback: `once was enough` }]);
        const now = turn();
        const both = [words(consent.ask(now, CLICK)), words(consent.ask(now, CLICK))];
        now.run.resolve({ kind: `permission`, requestId: cards[0]?.requestId ?? ``, decision: `once` });
        expect((await Promise.all(both)).filter((said) => said === `yes`)).toHaveLength(1);
        expect(cards).toHaveLength(2);
    });
});
