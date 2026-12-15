import { liveApplyOffered } from "./liveApply";

// The live step is drawn only where both sides can do it: the daemon says the change only adds steps, and the machine
// running the sandbox says its agent can apply live. One under way or refused stays drawn, so its state stays in view.

const facts = { eligible: true, host: `rog`, able: true, underway: false };

it(`is offered where the change only adds steps and the machine can apply it live`, () => {
    expect(liveApplyOffered(facts)).toBe(true);
});

it(`is not offered for a change that edits a step, by a machine that cannot, or with no machine connected`, () => {
    expect(liveApplyOffered({ ...facts, eligible: false })).toBe(false);
    expect(liveApplyOffered({ ...facts, able: false })).toBe(false);
    expect(liveApplyOffered({ ...facts, host: undefined })).toBe(false);
});

it(`stays drawn while one is under way or refused, whatever the verdict says now`, () => {
    expect(liveApplyOffered({ eligible: false, host: undefined, able: false, underway: true })).toBe(true);
});
