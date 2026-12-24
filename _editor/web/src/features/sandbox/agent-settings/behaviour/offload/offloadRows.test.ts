// Pins what a pick in "Where heavy work runs" writes (settings `offload`) and how a runner is offered and named.
import type { RunnerSummary } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { HERE, unavailableRunner, withCommandTarget } from "./offloadRows";

const omen: RunnerSummary = { id: `runner-omen`, label: `Gaming PC`, host: `omen`, online: true, parity: `current` };
const asleep: RunnerSummary = { id: `runner-rog`, host: `rog`, online: false, parity: `current` };

describe(`where heavy work runs`, () => {
    test(`picking a runner sets that kind alone, and picking this sandbox removes it`, () => {
        const sent = withCommandTarget({ commands: { vitest: `runner-rog` }, sessions: `auto` }, `bun-test`, `runner-omen`);
        expect(sent).toEqual({ commands: { vitest: `runner-rog`, "bun-test": `runner-omen` }, sessions: `auto` });
        expect(withCommandTarget(sent, `vitest`, HERE)).toEqual({ commands: { "bun-test": `runner-omen` }, sessions: `auto` });
    });

    test(`a pick naming an offline or vanished runner says the work runs here meanwhile`, () => {
        expect(unavailableRunner(undefined, [omen])).toBeUndefined();
        expect(unavailableRunner(`runner-omen`, [omen])).toBeUndefined();
        expect(unavailableRunner(`runner-rog`, [asleep])).toBe(`runner-rog is offline, so this runs here until it's back.`);
        expect(unavailableRunner(`runner-gone`, [omen])).toBe(`The runner "runner-gone" is no longer set up, so this runs here.`);
    });

    // Which runner is decided as each command starts, so only a fleet with none at all is worth a word.
    test(`any machine with room says nothing while there is a runner, and that the work runs here while there is none`, () => {
        expect(unavailableRunner(`auto`, [asleep])).toBeUndefined();
        expect(unavailableRunner(`auto`, [])).toBe(`Runs here until a runner is set up on one of your machines.`);
    });
});
