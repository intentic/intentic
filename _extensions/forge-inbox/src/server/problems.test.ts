import { aBatch, anAgent, anIssue, aPull, pullFacts } from "../item.testing.js";
import type { Item } from "../wire.js";
import { startsUnasked } from "./problems.js";
import { fixBase } from "./snapshot.js";

/* Which items an agent may start on without a press. How many start, and what a press on an item with an attempt does,
   are the sandbox's own (its extensions/problems/ suites). */

// The owner's own issue: the plainest thing an agent starts on.
const mine = (over: Partial<Item> = {}): Item => anIssue({ own: true, author: `radarsu`, association: `OWNER`, ...over });
const failing = pullFacts({ checks: `failure` });

test.each<[string, Item]>([
    [`the connected account's own issue nobody is on`, mine()],
    [`its pull request whose checks fail`, aPull({ lane: `checks`, pull: failing })],
    [`its pull request whose review is asked`, aPull({ lane: `review` })],
    [`a member's issue`, anIssue({ association: `MEMBER` })],
    [`a collaborator's issue`, anIssue({ association: `COLLABORATOR` })],
    [`security alerts, about code only a writer could push`, aBatch()],
])(`an agent starts unasked on %s`, (_, item) => {
    expect(startsUnasked(item)).toBe(true);
});

test.each<[string, Item]>([
    // Whoever opens an issue writes part of the brief: a stranger's keeps waiting for a person's press.
    [`a stranger's issue`, anIssue({ association: `NONE` })],
    [`a past contributor's issue`, anIssue({ association: `CONTRIBUTOR` })],
    [`an issue whose author the forge does not place`, anIssue({ association: undefined })],
    [`a green pull request`, aPull()],
    [`a draft`, aPull({ lane: `author` })],
    [`a failing run the Pipelines board owns`, aPull({ lane: `pipelines`, pull: failing })],
    [`an issue already fixed`, mine({ fixedBy: { sha: `1a2b3c4`, subject: `fix: it`, pushed: false } })],
    [`an issue somebody else is on`, mine({ lane: `others` })],
    // An ended attempt hands the item to the reader; an automation's wake is an agent too.
    [`an issue an agent gave back`, mine({ agent: anAgent(`ended`) })],
    [`an issue an agent is on`, mine({ agent: anAgent(`working`) })],
])(`and never on %s`, (_, item) => {
    expect(startsUnasked(item)).toBe(false);
});

// Derived, never drawn, so agents already on items still join after an update.
test(`an item's conversation id stays what it was`, () => {
    expect(fixBase(`intentic:issue:72`)).toBe(`forge-0j4ath501odrk8`);
});
