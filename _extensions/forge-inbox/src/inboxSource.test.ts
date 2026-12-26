import { findingOf, findingsOf } from "./inboxSource.js";
import { aBatch, anAgent, anIssue, aPull, pullFacts } from "./item.testing.js";
import type { Item } from "./wire.js";

/* The board's items as the Inbox's findings: whose move by the board's own rule, and its press only where the board's
   row would offer it. */

const failing = pullFacts({ checks: `failure` });

test.each<[string, Item, string, string, boolean | undefined]>([
    [`an issue nobody is on`, anIssue(), `you`, `info`, false],
    [`an issue its agent gave back`, anIssue({ agent: anAgent(`ended`) }), `you`, `warning`, true],
    [`an issue an agent works on`, anIssue({ agent: anAgent(`working`) }), `agent`, `info`, undefined],
    [`a pull request whose checks fail`, aPull({ lane: `checks`, pull: failing }), `you`, `warning`, true],
    [`a pull request waiting on others`, aPull({ lane: `others` }), `others`, `info`, undefined],
    [`code scanning alerts`, aBatch(), `you`, `info`, false],
    [`malware nobody is on`, aBatch({ kind: `malware` }), `you`, `danger`, true],
    [`malware an agent works on`, aBatch({ kind: `malware`, agent: anAgent(`working`) }), `agent`, `info`, undefined],
])(`%s: whose move, how loud, and the press`, (_, item, move, severity, loud) => {
    const finding = findingOf(item);
    expect<readonly unknown[]>([finding.move, finding.severity, finding.fix?.loud]).toEqual([move, severity, loud]);
});

test(`what is closed from here, and a failing run the Pipelines board shows, are left out`, () => {
    const items = [anIssue(), aPull({ lane: `pipelines` }), anIssue({ number: 9, lane: `closed` })];
    expect(findingsOf(items).map((finding) => finding.id)).toEqual([`intentic:issue:72`]);
});
