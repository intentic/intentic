import { anAgent, anIssue, aPull, pullFacts } from "./item.testing.js";
import { attentionOf, type Owed, owedOf } from "./owed.js";
import type { Item } from "./wire.js";

/* The one rule the badge, the sections and the agent's tool count by: an item counts only when its next move is the
   reader's. */

const fixedBy = { sha: `b`.repeat(40), subject: `fix: keep scrollback`, pushed: false };

test.each<[string, Item, Owed | undefined]>([
    [`an issue nobody is on`, anIssue(), `unowned`],
    [`one its agent gave back`, anIssue({ agent: anAgent(`ended`) }), `handed-back`],
    [`one an agent works on`, anIssue({ agent: anAgent(`working`) }), undefined],
    [`one whose agent is to resume by itself`, anIssue({ agent: anAgent(`waiting`) }), undefined],
    [`one assigned to somebody else`, anIssue({ lane: `others` }), undefined],
    [`an agent asking the reader`, aPull({ lane: `author`, agent: anAgent(`needs-you`) }), `answer`],
    [`a fix held for review`, anIssue({ agent: anAgent(`ready`) }), `held`],
    [`a landed fix still to ship`, anIssue({ agent: anAgent(`landed`) }), `ship`],
    [`a committed fix still to ship`, anIssue({ fixedBy }), `ship`],
    [`a pushed fix whose issue is open`, anIssue({ fixedBy: { ...fixedBy, pushed: true } }), `close`],
    [`failing checks`, aPull({ lane: `checks` }), `checks`],
    [`failing checks the Pipelines board owes`, aPull({ lane: `pipelines` }), undefined],
    [`a review asked of the reader`, aPull({ lane: `review` }), `review`],
    [`a review an agent is doing`, aPull({ lane: `review`, agent: anAgent(`working`) }), undefined],
    [`a review its agent has finished`, aPull({ lane: `review`, agent: anAgent(`ended`) }), `review`],
    [`a pull request ready to merge`, aPull(), `merge`],
    [`one waiting on its author`, aPull({ lane: `author` }), undefined],
    [`one closed from here`, anIssue({ lane: `closed` }), undefined],
    [`a blocked account's issue`, anIssue({ blocked: `b1` }), undefined],
])(`owedOf %s`, (_, item, owes) => {
    expect(owedOf(item)).toBe(owes);
});

test(`the badge counts what is owed, tells the agents at work apart, and is a warning only for trouble`, () => {
    const own = anIssue({ own: true });
    expect(attentionOf([own, aPull(), anIssue({ agent: anAgent(`working`) })])).toEqual({ owed: 2, handled: 1, tone: `info` });
    expect(attentionOf([anIssue(), aPull()]).tone).toBe(`warning`);
    expect(attentionOf([own, aPull({ lane: `checks`, pull: pullFacts({ head: `feat/scrollback` }) })]).tone).toBe(`warning`);
});
