import { aBatch, anAgent, anIssue, aPull, NOW, pullFacts } from "../item.testing.js";
import type { Item } from "../wire.js";
import { problemOf, startsUnasked } from "./problems.js";
import { fixBase } from "./snapshot.js";

/* Which items an agent may start on without a press, and what the sandbox is told of one. How many start, and what a
   press on an item with an attempt does, are the sandbox's own (its extensions/problems/ suites). */

const HOUR = 60 * 60_000;

// The owner's own issue, moved an hour ago: the plainest thing an agent starts on.
const mine = (over: Partial<Item> = {}): Item => anIssue({ own: true, author: `radarsu`, association: `OWNER`, updatedAt: NOW - HOUR, ...over });
const failing = (over: Partial<Item> = {}): Item => aPull({ lane: `checks`, pull: pullFacts({ checks: `failure` }), updatedAt: NOW - HOUR, ...over });

describe(`which items start an agent without a press`, () => {
    test(`the connected account's own issue nobody is on, and a pull request whose checks fail or whose review is asked`, () => {
        expect(startsUnasked(mine())).toBe(true);
        expect(startsUnasked(failing())).toBe(true);
        expect(startsUnasked(aPull({ lane: `review`, pull: pullFacts({ reviewRequested: true }) }))).toBe(true);
    });

    test(`somebody who can already push to the repository counts as the owner's side`, () => {
        for (const association of [`OWNER`, `MEMBER`, `COLLABORATOR`]) {
            expect(startsUnasked(anIssue({ association }))).toBe(true);
        }
    });

    test(`a batch of GitHub's security alerts, about code only a writer could push`, () => {
        expect(startsUnasked(aBatch())).toBe(true);
        expect(startsUnasked(aBatch({ kind: `malware` }))).toBe(true);
        expect(startsUnasked(aBatch({ agent: anAgent(`ended`) }))).toBe(false);
    });

    // Whoever opens an issue writes part of the brief: a stranger's keeps waiting for a person's press.
    test(`a stranger's item never does, nor one whose author the forge does not place`, () => {
        for (const association of [`NONE`, `CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR`, undefined]) {
            expect(startsUnasked(anIssue({ association }))).toBe(false);
        }
    });

    test(`nothing the press is not asked for: a green pull request, a draft's author, a failing run the Pipelines board owns, an issue already fixed`, () => {
        expect(startsUnasked(aPull())).toBe(false);
        expect(startsUnasked(aPull({ lane: `author` }))).toBe(false);
        expect(startsUnasked(aPull({ lane: `pipelines`, pull: pullFacts({ checks: `failure` }) }))).toBe(false);
        expect(startsUnasked(mine({ fixedBy: { sha: `1a2b3c4`, subject: `fix: it`, pushed: false } }))).toBe(false);
        expect(startsUnasked(mine({ lane: `others` }))).toBe(false);
    });

    // An ended attempt hands the item to the reader; an automation's wake is an agent too.
    test(`no item an agent was ever joined to, whatever became of it`, () => {
        for (const stance of [`working`, `needs-you`, `ready`, `landed`, `waiting`, `ended`] as const) {
            expect(startsUnasked(mine({ agent: anAgent(stance) }))).toBe(false);
        }
    });
});

test(`an item is told to the sandbox under its derived conversation, named for its verb, always as carrying outside words`, () => {
    const issue = mine({ number: 72 });
    expect(problemOf(issue, undefined, { login: `radarsu`, now: NOW })).toMatchObject({ id: fixBase(`intentic:issue:72`), outside: `GitHub`, title: expect.stringMatching(/^Fix #72: /u) });
    expect(problemOf(failing({ number: 71 }), undefined, { now: NOW })).toMatchObject({ id: fixBase(`intentic:pull:71`), title: expect.stringMatching(/^Review #71: /u) });
    // Derived, never drawn, so agents already on items when the attempts moved to the sandbox's service still join.
    expect(fixBase(`intentic:issue:72`)).toMatch(/^forge-[a-z0-9]{14}$/u);
});
