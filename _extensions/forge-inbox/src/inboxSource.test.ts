import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { extensionIdOf } from "@intentic/extension-manifest";
import { messages } from "./i18n.js";
import { findingOf, findingsOf } from "./inboxSource.js";
import { aBatch, anAgent, anAlert, anIssue, aPull, pullFacts } from "./item.testing.js";
import { manifest } from "./manifest.js";

await registerExtensionMessages(extensionIdOf(manifest), messages);

/* The board's items as the Inbox's findings: whose move by the board's own rule, its press only where the board's row
   would offer it, and a failing run the Pipelines board shows left to that board's CI row. */

describe(`the forge's findings`, () => {
    it(`files an issue nobody is on as the reader's move, with the board's agent press on it`, () => {
        const finding = findingOf(anIssue());
        expect(finding).toMatchObject({ id: `intentic:issue:72`, facet: `forge`, where: `intentic`, ref: `#72`, move: `you`, severity: `info` });
        expect(finding.fix).toMatchObject({ label: `Fix with agent`, role: `forge-fix`, loud: false });
    });

    it(`is loud and a warning where the agent gave the issue back, and the press continues that attempt`, () => {
        const finding = findingOf(anIssue({ agent: anAgent(`ended`, { label: `Gave it back` }) }));
        expect(finding).toMatchObject({ move: `you`, severity: `warning`, agent: { stance: `ended`, label: `Gave it back` } });
        expect(finding.fix).toMatchObject({ loud: true, attempt: { summary: `Gave it back`, continuable: true } });
    });

    it(`files an issue an agent works on as the agent's move, with no second press`, () => {
        const finding = findingOf(anIssue({ agent: anAgent(`working`) }));
        expect(finding.move).toBe(`agent`);
        expect(finding.fix).toBeUndefined();
    });

    it(`says a pull request's failing checks and offers a review agent on them`, () => {
        const finding = findingOf(aPull({ lane: `checks`, pull: pullFacts({ checks: `failure` }) }));
        expect(finding).toMatchObject({ ref: `#71`, move: `you`, owes: `Checks fail`, severity: `warning` });
        expect(finding.fix).toMatchObject({ label: `Review with agent`, loud: true });
    });

    it(`files a batch of code scanning alerts as one routine row, malware nobody is on as a breakage`, () => {
        const scan = findingOf(aBatch({ alerts: [anAlert(), anAlert({ number: 2 })] }));
        expect(scan).toMatchObject({ ref: `2 code scanning alerts`, move: `you`, severity: `info` });
        expect(scan.fix).toMatchObject({ label: `Fix with agent`, role: `forge-fix`, loud: false });
        const malware = findingOf(aBatch({ kind: `malware` }));
        expect(malware).toMatchObject({ ref: `1 malware alert`, severity: `danger` });
        expect(malware.fix).toMatchObject({ loud: true });
        expect(findingOf(aBatch({ kind: `malware`, agent: anAgent(`working`) }))).toMatchObject({ move: `agent`, severity: `info` });
    });

    it(`leaves out what is closed from here and a failing run the Pipelines board shows`, () => {
        const items = [anIssue(), aPull({ lane: `pipelines` }), anIssue({ number: 9, lane: `closed` }), aPull({ number: 8, lane: `others` })];
        expect(findingsOf(items).map((finding) => [finding.ref, finding.move])).toEqual([
            [`#72`, `you`],
            [`#8`, `others`],
        ]);
    });
});
