//
// Needs jsdom: the follow's import chain reaches the app's router and theme, both of which touch the document.
import "@intentic/testing/dom";
import type { EnvironmentDevSwapWait } from "@intentic/sandbox-contract/schemas/environment";
import { effectScope, nextTick, ref } from "vue";
import type { DevRebuildRun } from "../environment/rebuild/useDevRebuild";

jest.doMock(`../../../router`, () => ({ router: { push: jest.fn(), currentRoute: { value: { name: `chat`, params: {} } } } }));

const { heldCard, onOwnRelease, rebuildReceipt } = await import("./restartWatch");

// A rebuild takes minutes and interrupts nothing, which is exactly why nobody watches it land: the reader is on
// another screen by then, and that is where the result has to arrive.

const run = (over: Partial<DevRebuildRun> = {}): DevRebuildRun => ({
    phase: `done`,
    startedAt: 1_000,
    endedAt: 217_000,
    lines: [],
    exitCode: 0,
    quietFor: 0,
    trouble: undefined,
    heardAt: 217_000,
    unheard: false,
    stage: `swap`,
    stageAt: { compile: 1_000, image: 40_000, swap: 200_000 },
    detail: undefined,
    layers: undefined,
    fraction: 1,
    swapAssumed: false,
    hold: undefined,
    waiting: false,
    swapping: false,
    tasks: undefined,
    waitingSince: undefined,
    waits: [],
    releasedAt: undefined,
    ...over,
});

describe(`what a settled rebuild is worth saying`, () => {
    // The reader pressed Cancel on the card; a receipt finding them elsewhere would tell them what they just did.
    it(`says nothing of a rebuild somebody cancelled`, () => {
        expect(rebuildReceipt(`building`, run({ phase: `cancelled`, exitCode: 130 }))).toBeUndefined();
    });

    it(`reports the build it just finished, and how long it took`, () => {
        const receipt = rebuildReceipt(`restarting`, run());
        expect(receipt?.title).toBe(`Rebuilt from your checkout in 3m 36s`);
        expect(receipt?.tone).toBe(`done`);
        expect(receipt?.actions?.[0]?.label).toBe(`See the log`);
    });

    it(`names the exit code when the machine refused the build`, () => {
        const receipt = rebuildReceipt(`building`, run({ phase: `failed`, exitCode: 100, trouble: `no space left on device` }));
        expect(receipt?.tone).toBe(`problem`);
        expect(receipt?.title).toContain(`exit 100`);
        expect(receipt?.detail).toBe(`no space left on device`);
    });

    it(`says a rebuild stopped reporting rather than calling it finished`, () => {
        expect(rebuildReceipt(`building`, run({ phase: `lost`, exitCode: undefined }))?.title).toContain(`stopped reporting`);
    });

    // A swap that never answered is not a log that went quiet: the receipt says what the card says.
    it(`says the page lost contact when the restart it was waiting on never answered`, () => {
        const receipt = rebuildReceipt(`restarting`, run({ phase: `lost`, exitCode: undefined, unheard: true }));
        expect(receipt?.title).toBe(`This page lost contact with your sandbox while it was restarting.`);
        expect(receipt?.tone).toBe(`problem`);
    });

    it(`counts no clock for a build adopted mid-flight, whose start nothing here saw`, () => {
        expect(rebuildReceipt(`building`, run({ startedAt: undefined }))?.title).toBe(`Rebuilt from your checkout in a few minutes`);
    });

    it(`stays quiet while the build is still running`, () => {
        expect(rebuildReceipt(`building`, run({ phase: `restarting` }))).toBeUndefined();
    });

    it(`stays quiet for a run that was already over, which nobody was waiting on`, () => {
        expect(rebuildReceipt(`done`, run())).toBeUndefined();
        expect(rebuildReceipt(undefined, run())).toBeUndefined();
    });
});

// BUILT AND HELD: the card that finds the reader wherever they are, and the first moment of the restart's story.
describe(`the card a held restart raises`, () => {
    const held = (): DevRebuildRun => run({ phase: `building`, endedAt: undefined, exitCode: undefined, waiting: true, waitingSince: 200_000 });

    it(`says nothing while the gate is not holding`, () => {
        expect(heldCard(run({ phase: `building`, endedAt: undefined, exitCode: undefined }), async () => undefined, 0)).toBeUndefined();
        expect(heldCard(run(), async () => undefined, 0)).toBeUndefined();
    });

    it(`says what the press costs, counting the agents it would cut`, () => {
        expect(heldCard(held(), async () => undefined, 0)?.detail).toBe(`Restarting takes about 30 seconds.`);
        expect(heldCard(held(), async () => undefined, 2)?.detail).toBe(`Restarting takes about 30 seconds and interrupts 2 agents mid-turn.`);
    });

    // The same story as the restart card and the receipt, so the lane turns this card into them in place.
    it(`hands its Restart now the release's own work, so the button holds while it is out`, async () => {
        let finish: (() => void) | undefined;
        const release = jest.fn(() => new Promise<void>((resolve) => (finish = resolve)));
        const card = heldCard(held(), release, 0);
        expect(card?.story).toBe(rebuildReceipt(`restarting`, run())?.story);

        const pressed = card?.actions?.[0]?.run();
        expect(release).toHaveBeenCalledTimes(1);
        expect(pressed).toBeInstanceOf(Promise);
        finish?.();
        await pressed;
    });
});

// "Once no agent is mid-turn": the sandbox lets the gate through itself, seconds before it goes, and its word for it is
// drawn as a press of Restart now is.
it(`takes the sandbox's word that it let its held gate through, once, and none of its others`, async () => {
    const phase = ref<EnvironmentDevSwapWait["phase"] | undefined>(undefined);
    const letThrough = jest.fn();
    const scope = effectScope();
    scope.run(() => onOwnRelease(() => phase.value, letThrough));
    for (const said of [`waiting`, `failed`, `waiting`] as const) {
        phase.value = said;
        await nextTick();
    }
    expect(letThrough).not.toHaveBeenCalled();

    phase.value = `released`;
    await nextTick();
    phase.value = undefined;
    await nextTick();
    scope.stop();
    expect(letThrough).toHaveBeenCalledTimes(1);
});
