import { mocked } from "@intentic/testing/bun";
import type { ResolveAsk } from "../../../models/fleet/agentActions";

// The board's presses: which channel each outcome reports on, and a second press on a card while its first is out.
// Browser-needing modules and agentActions are stubbed; the per-card store is real, with an empty roster under it.
const stub = {
    fleet: { value: [] as unknown[] },
    notice: { value: undefined as string | undefined },
    // The deferred halves of the two calls under test, so a test can leave one out and settle the other.
    asks: [] as ((answer: ResolveAsk) => void)[],
    lands: [] as ((answer: { landed: boolean; changed: boolean }) => void)[],
    // The app's one self-retiring receipt lane, so a test can tell an outcome from a failure by which channel it took.
    said: [] as string[],
    // The shared sentence both land presses take, held here so a test proves they pass the same one rather than each
    // inventing its own wording.
    nothingLanded: `Nothing to land: this conversation's branch holds no work your workspace doesn't already have.`,
    // Cards the store answers `agentById` with, and what each press of the watch's Stop asked the store to do.
    agents: new Map<string, { watches?: { id: string }[]; jobs?: { id: string; watch?: string; endedAt?: number }[]; owner?: { email: string } }>(),
    unwatched: new Set<string>(),
    stoppedJobs: new Set<string>(),
};

jest.doMock("../../../models/fleet/useAgents", () => ({
    useAgents: () => ({
        fleet: stub.fleet,
        refresh: async () => undefined,
        notice: stub.notice,
        stopWatching: async (id: string) => {
            stub.unwatched.add(id);
        },
        // A job that had already exited answers that nothing stopped (useAgents-actions.ts StopOutcome), never a refusal.
        stopJob: async (id: string, jobId: string) => {
            if (jobId.startsWith(`exited`)) {
                return { stopped: false, stopReason: `that job has already ended` };
            }
            stub.stoppedJobs.add(`${id}/${jobId}`);
            return { stopped: true };
        },
        agentById: (id: string) => stub.agents.get(id),
    }),
}));
jest.doMock("../../../models/fleet/fleetScope", () => ({ otherFleet: { value: [] } }));
jest.doMock("../../../workbench/notifications/notifications", () => ({
    useNotifications: () => ({
        say: (message: string) => stub.said.push(message),
    }),
}));
jest.doMock("../../../models/sandbox/live/fleetAcross", () => ({ refreshAcross: () => undefined, otherBoxes: { value: [] } }));
jest.doMock("../../../models/fleet/useAgents-registry", () => ({ registry: { value: [] } }));
jest.doMock("../../../models/fleet/agentActions", () => ({
    askAgentToResolve: jest.fn(() => new Promise((settle) => stub.asks.push(settle))),
    landAgent: jest.fn(() => new Promise((settle) => stub.lands.push(settle))),
    discardAgent: jest.fn(async () => undefined),
    invalidateAgentAction: jest.fn(async () => undefined),
    stopAgent: jest.fn(async () => undefined),
    nothingLanded: () => stub.nothingLanded,
}));

// The question before a press on somebody else's card (foreignPress): the real module, over a signed-in reader.
jest.doMock("../../../client/auth/useAuth", () => ({ useAuth: () => ({ user: { value: { email: `me@example.com` } } }) }));
jest.doMock("../../../workbench/presence/usePresence", () => ({ presenceOthers: { value: [] } }));

const { askAgentToResolve, landAgent } = await import("../../../models/fleet/agentActions");
const { answerForeign, foreignAsk } = await import("../../../models/fleet/presses/foreignPress");
const { pendingOn } = await import("../../../models/fleet/useAgents-provisional");
const { foreignPressOf, useAgentDrag } = await import("./useAgentDrag");
const { askedOf } = await import("../../../models/fleet/presses/handBack");

afterEach(() => {
    stub.agents.clear();
    stub.unwatched.clear();
    stub.stoppedJobs.clear();
    stub.asks.length = 0;
    stub.lands.length = 0;
    stub.said.length = 0;
    stub.notice.value = undefined;
    mocked(askAgentToResolve).mockClear();
    mocked(landAgent).mockClear();
});

// TWO KINDS OF "the turn didn't go", ONE OF WHICH IS GOOD NEWS. The board's notice is a problem toast that warns,
// which is right for a refusal and wrong for a press that found nothing left to do and
// put the card right. That one takes the floating receipt instead, so the reader isn't warned about a repair.
it("reports a press that repaired the card as an outcome, and a refusal as a failure", async () => {
    const { resolveNow } = useAgentDrag();

    const repaired = resolveNow(`a`);
    stub.asks[0]?.({ kind: `settled`, why: `Nothing is blocking this any more: it's ready to land.` });
    await repaired;
    expect(stub.said).toEqual([`Nothing is blocking this any more: it's ready to land.`]);
    expect(stub.notice.value).toBeUndefined();

    const refused = resolveNow(`b`);
    stub.asks[1]?.({ kind: `refused`, why: `A rebase can't reach this.` });
    await refused;
    expect(stub.notice.value).toBe(`A rebase can't reach this.`);
    expect(stub.said).toHaveLength(1);
});

// The third kind: a turn opened in the chat and never taken (a Stop mid-read, a refusal at the door). The chat already
// said why, where it happened; a strip here would be the same sentence twice, and a receipt would call it news.
it("says nothing for a press the chat has already answered for", async () => {
    const { resolveNow } = useAgentDrag();

    const dropped = resolveNow(`a`);
    stub.asks[0]?.({ kind: `dropped` });
    await dropped;

    expect(stub.notice.value).toBeUndefined();
    expect(stub.said).toEqual([]);
});

// THE THIRD KIND OF "the press didn't do anything", and the one that used to pass for success. Merged-and-nothing-moved
// refuses nothing, so it takes neither the problem notice nor a throw — and the card carries no trace of it either way, so
// saying nothing left a press that did nothing looking exactly like one that worked.
it("gives a land that carried nothing the receipt, not silence and not the problem notice", async () => {
    const { landNow } = useAgentDrag();

    const carried = landNow(`a`);
    stub.lands[0]?.({ landed: true, changed: true });
    await carried;
    expect(stub.said).toEqual([]);
    expect(stub.notice.value).toBeUndefined();

    const empty = landNow(`b`);
    stub.lands[1]?.({ landed: true, changed: false });
    await empty;
    expect(stub.said).toEqual([stub.nothingLanded]);
    expect(stub.notice.value).toBeUndefined();
});

// Re-entry on one card stays a no-op: the card is dimmed and pointer-inert while its action is out, so a second press
// is a double-click.
it("refuses a second press on the same card while its action is still out", async () => {
    const { resolveNow } = useAgentDrag();

    const first = resolveNow(`a`);
    await resolveNow(`a`);

    expect(askAgentToResolve).toHaveBeenCalledTimes(1);
    expect(pendingOn(`a`)).toBe(`resolve`);

    stub.asks[0]?.({ kind: `sent` });
    await first;
    expect(pendingOn(`a`)).toBeUndefined();
});

// On a phone a card's land asks first, naming what goes where; the press itself goes only once confirmed, and never
// after a cancel. A desktop press states itself and goes at once.
describe("a land pressed on a card", () => {
    const CARD = { id: `a`, sandboxId: undefined, title: `Lane E`, diff: { files: 12, insertions: 40, deletions: 3 } };

    it("on a phone waits for the confirm, naming the card and its files, then lands the way it was pressed", async () => {
        const { pressLand, pendingLand, confirmLand } = useAgentDrag();
        await pressLand(CARD, `reland`, true);
        expect(landAgent).not.toHaveBeenCalled();
        expect(pendingLand.value).toEqual({ id: `a`, at: undefined, chosen: `reland`, title: `Lane E`, files: 12 });
        confirmLand();
        expect(pendingLand.value).toBeUndefined();
        expect(landAgent).toHaveBeenCalledWith(`a`, `check`, `cumulative`, false, undefined);
        stub.lands[0]?.({ landed: true, changed: true });
    });

    it("on a phone lands nothing once cancelled", async () => {
        const { pressLand, pendingLand, cancelLand, confirmLand } = useAgentDrag();
        await pressLand(CARD, `land`, true);
        cancelLand();
        confirmLand();
        expect(pendingLand.value).toBeUndefined();
        expect(landAgent).not.toHaveBeenCalled();
    });

    it("elsewhere goes at once", async () => {
        const { pressLand, pendingLand } = useAgentDrag();
        const pressed = pressLand(CARD, `land`, false);
        expect(pendingLand.value).toBeUndefined();
        expect(landAgent).toHaveBeenCalledWith(`a`, `check`, `outstanding`, false, undefined);
        stub.lands[0]?.({ landed: true, changed: true });
        await pressed;
    });
});

// 2026-10-04: a card whose watch waited on an `npm exec` at its prompt was cleared, and the command sat on in its pane
// for hours. The watch's Stop ends what the watch waits on.
it("the watch's Stop ends the command a job's watch waits on, and only disarms a watch no job holds", async () => {
    const { unwatchNow } = useAgentDrag();
    stub.agents.set(`held`, { watches: [{ id: `watch-q9xp` }], jobs: [{ id: `job-9672`, watch: `watch-q9xp` }, { id: `job-old`, watch: `watch-gone`, endedAt: 1 }] });
    await unwatchNow(`held`);
    expect([...stub.stoppedJobs]).toEqual([`held/job-9672`]);
    expect([...stub.unwatched]).toEqual([]);

    stub.agents.set(`ci`, { watches: [{ id: `watch-ci` }], jobs: [] });
    await unwatchNow(`ci`);
    expect([...stub.stoppedJobs]).toEqual([`held/job-9672`]);
    expect([...stub.unwatched]).toEqual([`ci`]);
});

// A job that exited a moment before the press stops nothing, and the watches no job holds are still disarmed (2026-11-23).
it("the watch's Stop still disarms the other watches when one job had already exited", async () => {
    const { unwatchNow } = useAgentDrag();
    stub.agents.set(`racing`, {
        watches: [{ id: `watch-a` }, { id: `watch-b` }, { id: `watch-free` }],
        jobs: [
            { id: `exited-1`, watch: `watch-a` },
            { id: `job-2`, watch: `watch-b` },
        ],
    });
    await unwatchNow(`racing`);
    expect([...stub.stoppedJobs]).toEqual([`racing/job-2`]);
    expect([...stub.unwatched]).toEqual([`racing`]);
});

// SOMEBODY ELSE'S CONVERSATION ASKS BEFORE IT LANDS. The question comes before the card is held, so a no leaves the card
// as it was: nothing landing, nothing claimed, and the next press free to ask again.
describe(`a land of a conversation somebody else owns`, () => {
    const theirs = { id: `a`, sandboxId: undefined, title: `Fix signup`, diff: undefined };

    beforeEach(() => {
        stub.agents.set(`a`, { owner: { email: `anna@example.com` } });
    });
    afterEach(() => answerForeign(false));

    it(`waits for the reader's yes, then lands`, async () => {
        const drag = useAgentDrag();
        const pressed = drag.landNow(`a`);
        await Promise.resolve();
        expect(foreignAsk.value?.owner.email).toBe(`anna@example.com`);
        expect(landAgent).not.toHaveBeenCalled();
        expect(pendingOn(`a`, undefined)).toBeUndefined();

        answerForeign(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(landAgent).toHaveBeenCalledTimes(1);
        stub.lands[0]?.({ landed: true, changed: true });
        await pressed;
    });

    it(`lands nothing and holds nothing on a no`, async () => {
        const drag = useAgentDrag();
        const pressed = drag.landNow(`a`);
        await Promise.resolve();
        answerForeign(false);
        await pressed;
        expect(landAgent).not.toHaveBeenCalled();
        expect(pendingOn(`a`, undefined)).toBeUndefined();
    });

    it(`asks before the presses that decide what becomes of the work, and no others`, () => {
        expect(foreignPressOf(`land`)).toBe(`land`);
        expect(foreignPressOf(`reland`)).toBe(`land`);
        expect(foreignPressOf(`restoreDeleted`)).toBe(`land`);
        expect(foreignPressOf(`discard`)).toBe(`discard`);
        expect(foreignPressOf(`stop`)).toBeUndefined();
        expect(foreignPressOf(`resolve`)).toBeUndefined();
        expect(foreignPressOf(`archive`)).toBeUndefined();
    });

    it(`asks its own question on a phone instead of the board's generic one`, async () => {
        const drag = useAgentDrag();
        const pressed = drag.pressLand(theirs, `land`, true);
        await Promise.resolve();
        expect(drag.pendingLand.value).toBeUndefined();
        expect(foreignAsk.value?.id).toBe(`a`);
        answerForeign(false);
        await pressed;
    });
});

// The board's drop and the review's Fix hand a conflict back the same way: a review opened after the drop says the agent
// is on it, rather than offering Fix again while the turn the drop started is fixing it.
it("marks the agent as on it, as the review's own press does, and unmarks a press that started no turn", async () => {
    const { resolveNow } = useAgentDrag();

    const sent = resolveNow(`a`);
    expect(askedOf(`a`)).toBe(true);
    stub.asks[0]?.({ kind: `sent` });
    await sent;
    expect(askedOf(`a`)).toBe(true);

    const dropped = resolveNow(`b`);
    stub.asks[1]?.({ kind: `dropped` });
    await dropped;
    expect(askedOf(`b`)).toBe(false);
});
