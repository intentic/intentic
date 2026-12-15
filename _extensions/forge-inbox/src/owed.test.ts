import { anAgent, anIssue, aPull, NOW } from "./item.testing.js";
import { attentionOf, owedOf } from "./owed.js";

/* The one rule the badge, the sections and the agent's tool count by: an item counts only when its next move is the
   reader's. */

describe(`owedOf`, () => {
    it(`counts an issue nobody is on, and one its agent gave back`, () => {
        expect(owedOf(anIssue())).toBe(`unowned`);
        expect(owedOf(anIssue({ agent: anAgent(`ended`) }))).toBe(`handed-back`);
    });

    it(`does not count an issue an agent works on, or one assigned to somebody else`, () => {
        expect(owedOf(anIssue({ agent: anAgent(`working`) }))).toBeUndefined();
        expect(owedOf(anIssue({ agent: anAgent(`waiting`) }))).toBeUndefined();
        expect(owedOf(anIssue({ lane: `others`, assignees: [`colleague`] }))).toBeUndefined();
    });

    it(`counts an agent waiting on the reader, and a fix held for review`, () => {
        expect(owedOf(anIssue({ agent: anAgent(`needs-you`) }))).toBe(`answer`);
        expect(owedOf(aPull({ lane: `author`, agent: anAgent(`needs-you`) }))).toBe(`answer`);
        expect(owedOf(anIssue({ agent: anAgent(`ready`) }))).toBe(`held`);
    });

    it(`counts a fix still to ship, and a shipped fix whose issue is still open`, () => {
        expect(owedOf(anIssue({ agent: anAgent(`landed`) }))).toBe(`ship`);
        expect(owedOf(anIssue({ fixedBy: { sha: `b`.repeat(40), subject: `fix: keep scrollback`, pushed: false } }))).toBe(`ship`);
        expect(owedOf(anIssue({ fixedBy: { sha: `b`.repeat(40), subject: `fix: keep scrollback`, pushed: true } }))).toBe(`close`);
    });

    it(`counts a pull request's failing checks only where the Pipelines board does not already owe them`, () => {
        expect(owedOf(aPull({ lane: `checks` }))).toBe(`checks`);
        expect(owedOf(aPull({ lane: `pipelines`, pipelines: { runId: 9, url: `u` } }))).toBeUndefined();
    });

    it(`counts a review asked of the reader and a pull request ready to merge, never one waiting on its author or others`, () => {
        expect(owedOf(aPull({ lane: `review` }))).toBe(`review`);
        expect(owedOf(aPull())).toBe(`merge`);
        expect(owedOf(aPull({ lane: `author` }))).toBeUndefined();
        expect(owedOf(aPull({ lane: `others` }))).toBeUndefined();
    });

    it(`does not count a pull request whose review agent is reading it`, () => {
        expect(owedOf(aPull({ lane: `review`, agent: anAgent(`working`) }))).toBeUndefined();
        // Its review ended: the pull request is the reader's again, as its own state says.
        expect(owedOf(aPull({ lane: `review`, agent: anAgent(`ended`) }))).toBe(`review`);
    });

    it(`does not count what was closed from here`, () => {
        expect(owedOf(anIssue({ lane: `closed`, closedAt: NOW, actions: [`reopen`] }))).toBeUndefined();
    });
});

describe(`attentionOf`, () => {
    it(`counts what is owed, tells the agents at work apart, and is a warning only for trouble`, () => {
        expect(attentionOf([anIssue(), aPull(), anIssue({ number: 73, agent: anAgent(`working`) })])).toEqual({ owed: 2, handled: 1, tone: `info` });
        expect(attentionOf([anIssue(), aPull({ lane: `checks` })]).tone).toBe(`warning`);
        expect(attentionOf([anIssue({ agent: anAgent(`needs-you`) })]).tone).toBe(`warning`);
        expect(attentionOf([])).toEqual({ owed: 0, handled: 0, tone: `info` });
    });
});
