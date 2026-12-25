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

// Found on another screen minutes later: a receipt is owed for a build that ended while it was watched, and for nothing
// the reader did, saw end, or is still waiting on.
it.each([
    { was: `restarting`, now: run(), tone: `done` },
    { was: `building`, now: run({ phase: `failed`, exitCode: 100 }), tone: `problem` },
    { was: `restarting`, now: run({ phase: `lost`, exitCode: undefined, unheard: true }), tone: `problem` },
    { was: `building`, now: run({ phase: `cancelled`, exitCode: 130 }), tone: undefined },
    { was: `building`, now: run({ phase: `restarting` }), tone: undefined },
    { was: `done`, now: run(), tone: undefined },
    { was: undefined, now: run(), tone: undefined },
] as const)(`answers a rebuild going from $was to $now.phase with $tone`, ({ was, now, tone }) => {
    expect(rebuildReceipt(was, now)?.tone).toBe(tone);
});

// BUILT AND HELD: the card that finds the reader wherever they are, and the first moment of the restart's story.
describe(`the card a held restart raises`, () => {
    const held = (): DevRebuildRun => run({ phase: `building`, endedAt: undefined, exitCode: undefined, waiting: true, waitingSince: 200_000 });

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

// "At a quiet moment": the sandbox lets the gate through itself, seconds before it goes, and its word for it is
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
