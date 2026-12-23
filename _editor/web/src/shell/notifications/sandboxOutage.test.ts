// The card for the open sandbox gone quiet: which cause it speaks for, how soon, and what it carries.
import "@intentic/testing/dom";
import SandboxRecovery from "../../features/sandbox/gates/SandboxRecovery.vue";
import OutageWait from "../../features/sandbox/gates/OutageWait.vue";
import { RESTART_PATIENCE_MS } from "../../models/sandbox/live/sandboxRestart";
import type { RestartWork } from "../../workbench/operations/operationRestarts";
import type { DiagnosisNotice } from "../../features/sandbox/diagnosis/presentation";
import { BUSY_CARD_AFTER_MS, diagnosisCard, outageCardShown, restartCard, wakeCard } from "./sandboxOutage";

// The lane's one rule about a sandbox going quiet: whether the silence was asked for decides both what is said and
// how soon. Everything else in this file is wiring; this is the decision.

const rebuild: RestartWork = {
    sandbox: `sbx-1`,
    id: `dev-rebuild`,
    what: `Rebuilding from your checkout`,
    quiet: { title: `Restarting onto the image you built`, detail: `About half a minute, then this page reconnects on its own.` },
    startedAt: 0,
};

describe(`the card for a sandbox that has gone quiet`, () => {
    it(`speaks the moment a restart this browser asked for takes the sandbox away`, () => {
        // `stale` is the first half minute of an outage, which is deliberately invisible for silence nobody can
        // account for. This one is accounted for, and waiting to say so means saying it as the sandbox returns.
        const card = restartCard(rebuild, `stale`, 0);
        expect(card?.title).toBe(rebuild.quiet.title);
        expect(card?.detail).toBe(rebuild.quiet.detail);
        // Beneath it, how long the swap has run and usually takes.
        expect(card?.body).toBe(OutageWait);
    });

    it(`keeps saying it through every shape a swap takes from here`, () => {
        // `detached` is the edge's own verdict, and it arrives 20s into a 30s restart: the card used to disappear at
        // exactly the moment the wait started feeling long.
        for (const availability of [`stale`, `busy`, `detached`] as const) {
            expect(restartCard(rebuild, availability, 25_000)?.title).toBe(rebuild.quiet.title);
        }
    });

    it(`offers nothing to press, since the swap is already under way`, () => {
        expect(restartCard(rebuild, `busy`, 0)?.actions).toBeUndefined();
    });

    it(`stops promising half a minute once the restart has taken far longer than one`, () => {
        expect(restartCard(rebuild, `busy`, RESTART_PATIENCE_MS)).toBeUndefined();
    });

    it(`says nothing while the sandbox is answering, however much is being built`, () => {
        expect(restartCard(rebuild, `live`, 0)).toBeUndefined();
    });

    it(`answers a press from the moment of it, before the machine has taken the sandbox down`, () => {
        // A recreate creates first and drops the sandbox after, often ten seconds and more: without this the reader's
        // Apply answered nothing until the silence began.
        const pressed: RestartWork = { ...rebuild, id: `recreate`, fromPress: true };
        const card = restartCard(pressed, `live`, 0);
        expect(card?.title).toBe(rebuild.quiet.title);
        // Nothing is quiet yet, so there is no outage to time beneath it.
        expect(card?.body).toBeUndefined();
        // Once it is, the clock joins it.
        expect(restartCard(pressed, `stale`, 0)?.body).toBe(OutageWait);
    });

    it(`leaves a swap that never dropped the sandbox to the silence rule once the press has settled`, () => {
        // The record that waits for the sandbox to answer is ended only by an answer after a drop: shown over a live
        // sandbox, it could stand forever.
        expect(restartCard({ ...rebuild, id: `recreate`, fromPress: false }, `live`, 0)).toBeUndefined();
    });

    it(`claims nothing about a silence nobody here asked for`, () => {
        expect(restartCard(undefined, `stale`, 0)).toBeUndefined();
        expect(restartCard(undefined, `busy`, 45_000)).toBeUndefined();
    });
});

// The outage over a painted workspace, in the diagnosis's words: a calm wait while waiting is the answer, a warning with
// the recovery panel once the diagnosis found a way back, put away for this outage alone when dismissed.
describe(`the card for a sandbox that isn't answering`, () => {
    const notice = (over: Partial<DiagnosisNotice> = {}): DiagnosisNotice => ({
        title: `acme is busy`,
        body: `It's still running and will catch up by itself.`,
        waiting: true,
        tone: `info`,
        chain: [],
        action: undefined,
        otherActions: [],
        findings: [],
        passed: [],
        sayAtOnce: false,
        awaits: `answer`,
        ...over,
    });

    it(`is a calm wait with a spinner and no panel while nothing needs doing`, () => {
        const card = diagnosisCard(notice(), false, () => undefined);
        expect(card).toMatchObject({ kind: `condition`, tone: `info`, icon: `spinner`, spin: true, title: `acme is busy` });
        expect(card.detail).toBe(`It's still running and will catch up by itself.`);
        expect(card.body).toBeUndefined();
    });

    it(`says how long a wait with a clock has run and usually takes, beneath its sentence`, () => {
        const card = diagnosisCard(notice({ title: `Waking acme`, wait: { elapsedMs: 5_000, expectedMs: 60_000, giveUpMs: 180_000 } }), false, () => undefined);
        expect(card).toMatchObject({ tone: `info`, spin: true, body: OutageWait });
        expect(card.wide).toBeUndefined();
    });

    it(`is a title and its bar where there is nothing else to tell`, () => {
        const silent = diagnosisCard(notice({ title: `Reconnecting to acme…`, body: undefined, wait: { elapsedMs: 5_000 } }), false, () => undefined);
        expect(silent).not.toHaveProperty(`detail`);
        expect(silent.body).toBe(OutageWait);
        const wake = wakeCard(`Waking acme`, () => undefined);
        expect(wake).toMatchObject({ tone: `info`, spin: true, title: `Waking acme`, body: OutageWait });
        expect(wake).not.toHaveProperty(`detail`);
    });

    it(`carries the recovery panel once there is a way back, and can be put away`, () => {
        let dismissed = 0;
        const card = diagnosisCard(notice({ title: `acme isn't connected`, waiting: false, tone: `warning`, action: `fix` }), true, () => (dismissed += 1));
        expect(card).toMatchObject({ tone: `warning`, title: `acme isn't connected`, wide: true });
        expect(card.spin).toBeUndefined();
        expect(card.body).toBe(SandboxRecovery);
        card.dismiss?.();
        expect(dismissed).toBe(1);
    });

    it(`is up the moment a sleeping sandbox is known to be waking, before any silence has run out`, () => {
        const waking = notice({ title: `Waking acme`, sayAtOnce: true });
        expect(outageCardShown({ notice: waking, due: false, availability: `stale`, elapsedMs: 1_000 })).toBe(true);
        expect(outageCardShown({ notice: waking, due: false, availability: `starting`, elapsedMs: 0 })).toBe(true);
    });

    it(`waits out the usual silence for a cause it could only guess at`, () => {
        expect(outageCardShown({ notice: notice(), due: false, availability: `stale`, elapsedMs: 1_000 })).toBe(false);
        expect(outageCardShown({ notice: notice(), due: false, availability: `unreachable`, elapsedMs: 30_000 })).toBe(true);
        expect(outageCardShown({ notice: notice(), due: false, availability: `busy`, elapsedMs: BUSY_CARD_AFTER_MS - 1 })).toBe(false);
        expect(outageCardShown({ notice: notice(), due: false, availability: `busy`, elapsedMs: BUSY_CARD_AFTER_MS })).toBe(true);
    });

    it(`opens the panel for the other options a long wait earns, without turning the wait into a warning`, () => {
        const card = diagnosisCard(notice({ otherActions: [`fix`] }), false, () => undefined);
        expect(card).toMatchObject({ tone: `info`, spin: true, wide: true });
        expect(card.body).toBe(SandboxRecovery);
    });
});
