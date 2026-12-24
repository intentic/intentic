import type { SetupReport } from "@intentic/api-contract";
import {
    handoffOf,
    type HandoffInput,
    nudgeAfterMs,
    type NudgeReader,
    nudgeVariantOf,
    SLOW_BUILD_MS,
    STALLED_MS,
    waitedFrom,
} from "./commandHandoff";

// Pins the command's journey as values (locked until ready, claimed on either proof, handed once copied or given to the
// app), and which reader a stuck wait's correction addresses and when.

const ready: HandoffInput = { commandReady: true, claimedAt: null, report: null, copied: false, launched: false };
const report: SetupReport = { stage: `preflight`, failed: [], at: `2026-09-23T10:00:00Z` };

describe(`the command's journey to a machine`, () => {
    it.each<[string, HandoffInput, ReturnType<typeof handoffOf>]>([
        [`locked with no command, whatever else is true`, { ...ready, commandReady: false, claimedAt: `2026-09-23T10:00:00Z` }, `locked`],
        [`the reader's while nothing has happened to it`, ready, `yours`],
        [`handed once copied`, { ...ready, copied: true }, `handed`],
        [`handed once given to the app`, { ...ready, launched: true }, `handed`],
        [`claimed once a machine redeemed the code`, { ...ready, copied: true, claimedAt: `2026-09-23T10:00:00Z` }, `claimed`],
        [`claimed by a report arriving before the redemption`, { ...ready, report }, `claimed`],
    ])(`is %s`, (_, input, handoff) => {
        expect(handoffOf(input)).toBe(handoff);
    });
});

const reader: NudgeReader = { mobile: false, emailed: false, commandVisible: false, installing: false, downloaded: false, launched: false };

describe(`a stuck wait's correction`, () => {
    it.each<[string, NudgeReader, ReturnType<typeof nudgeVariantOf>]>([
        [`a phone that mailed itself the link`, { ...reader, mobile: true, emailed: true, commandVisible: true }, `emailed`],
        [`a terminal wherever the command is on screen`, { ...reader, commandVisible: true, installing: true }, `terminal`],
        [`an installer not yet downloaded`, { ...reader, installing: true }, `install`],
        [`an installer the reader downloaded`, { ...reader, installing: true, downloaded: true }, `downloaded`],
        [`a phone with the command folded away`, { ...reader, mobile: true }, `phone`],
        [`the app it was handed to`, { ...reader, launched: true }, `app`],
        [`the app it was handed to, which said it sets this PC up first`, { ...reader, launched: true, pcSetup: true }, `pcSetup`],
        [`the app's button nobody pressed`, reader, `button`],
        [`the app's button nobody pressed, whatever an earlier run said`, { ...reader, pcSetup: true }, `button`],
    ])(`addresses %s`, (_, input, variant) => {
        expect(nudgeVariantOf(input)).toBe(variant);
    });

    it(`waits three minutes where the command is not the path, forty seconds beside it`, () => {
        expect([nudgeAfterMs(true), nudgeAfterMs(false)]).toEqual([180_000, 40_000]);
        expect([STALLED_MS, SLOW_BUILD_MS]).toEqual([180_000, 360_000]);
    });

    it(`dates the wait from the later of the command and the reader's last act`, () => {
        expect(waitedFrom(5_000, 9_000)).toBe(9_000);
        expect(waitedFrom(9_000, 5_000)).toBe(9_000);
        expect(waitedFrom(5_000, undefined)).toBe(5_000);
        expect(waitedFrom(undefined, 9_000)).toBe(undefined);
    });
});
