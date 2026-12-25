import type { ProcessReport } from "../../app/environments/processes/processReport";
import { doneElsewhere, foldedOnSandbox, processTilesOf, sandboxesMade, sandboxRunOf, settledSetups } from "./processTiles";

const run = (over: Partial<ProcessReport> = {}): ProcessReport => ({
    id: `sandbox-setup:sbx_7`,
    kind: `sandbox-setup`,
    state: `running`,
    origin: `app`,
    subject: `shop`,
    sandboxId: `sbx_7`,
    ...over,
});

it(`draws no tile for a run the reader stopped, nor for what the face draws one of its own for`, () => {
    const signIn = run({ id: `sign-in:app`, kind: `sign-in`, state: `waiting`, waitingFor: `browser` });
    const tiles = processTilesOf([run(), run({ id: `fix:a`, kind: `fix`, state: `stopped` }), signIn], (report) => report.kind === `sandbox-setup`);
    expect(tiles.map((tile) => tile.id)).toEqual([`sign-in:app`]);
});

describe(`one sandbox, one tile`, () => {
    const tiled = new Set([`sbx_7`]);

    // One that asks or failed keeps its tile in the group: that is the way to the page that answers it.
    it.each([
        [`works`, run({ percent: 80 }), true],
        [`waits on this computer's own setup`, run({ state: `waiting`, waitingFor: `pcSetup` }), true],
        [`is a setup that finished`, run({ state: `done` }), true],
        [`is another kind that finished`, run({ id: `recreate:sbx_7`, kind: `recreate`, state: `done` }), false],
        [`failed`, run({ state: `failed` }), false],
        [`asks the reader`, run({ state: `waiting`, waitingFor: `consent` }), false],
        [`is of a sandbox with no tile`, run({ sandboxId: `sbx_8` }), false],
        [`is of no sandbox`, run({ sandboxId: undefined }), false],
    ])(`a run that %s: drawn on its sandbox's own tile %p`, (_case, report, folded) => {
        expect(foldedOnSandbox(report, tiled)).toBe(folded);
        expect(sandboxRunOf([report], `sbx_7`)).toBe(folded && report.state !== `done` ? report : undefined);
    });

    it(`puts away a finished setup for a sandbox the reader has, here or the one they are in`, () => {
        const done = run({ state: `done` });
        expect(settledSetups([done, run({ id: `sandbox-setup:sbx_9`, sandboxId: `sbx_9`, state: `done` })], tiled, undefined)).toEqual([done]);
        expect(settledSetups([done], new Set(), `sbx_7`)).toEqual([done]);
        expect(settledSetups([run()], tiled, undefined)).toEqual([]);
    });
});

describe(`a sandbox's own rail`, () => {
    const here = { id: `sbx_7`, slug: `shop` };
    const update = (over: Partial<ProcessReport> = {}): ProcessReport =>
        run({ id: `recreate:shop`, kind: `recreate`, state: `done`, subject: `shop`, sandboxId: undefined, ...over });

    it(`keeps the news of its own update, and drops another sandbox's`, () => {
        expect(doneElsewhere(update(), here)).toBe(false);
        expect(doneElsewhere(update({ id: `recreate:sandbox-82789f4106b4`, subject: `sandbox-82789f4106b4` }), here)).toBe(true);
        // A hosted sandbox, or one whose slug is not known yet: no recreate on this computer is its own.
        expect(doneElsewhere(update(), { id: `sbx_7`, slug: undefined })).toBe(true);
    });

    it(`drops another sandbox's finished run by its id, and keeps its own`, () => {
        expect(doneElsewhere(run({ state: `done` }), here)).toBe(false);
        expect(doneElsewhere(run({ state: `done`, sandboxId: `sbx_8` }), here)).toBe(true);
    });

    it(`keeps what still works or failed, and what is about no sandbox`, () => {
        expect(doneElsewhere(update({ state: `running`, subject: `other` }), here)).toBe(false);
        expect(doneElsewhere(update({ state: `failed`, subject: `other` }), here)).toBe(false);
        expect(doneElsewhere(run({ id: `pc-setup:this`, kind: `pc-setup`, state: `done`, subject: undefined, sandboxId: undefined }), here)).toBe(false);
    });
});

describe(`a sandbox a run has just made`, () => {
    it(`is named once its setup turns done, and not again while it stays done`, () => {
        expect(sandboxesMade([run()], [run({ state: `done` })])).toEqual([`sbx_7`]);
        expect(sandboxesMade([run({ state: `done` })], [run({ state: `done` })])).toEqual([]);
    });

    it(`is named when a finished setup leaves the list, the app putting it away by itself`, () => {
        expect(sandboxesMade([run({ state: `done` })], [])).toEqual([`sbx_7`]);
    });

    it(`is named for a setup already done when the face first hears the list`, () => {
        expect(sandboxesMade([], [run({ state: `done` })])).toEqual([`sbx_7`]);
    });

    it(`counts a folder's own sandbox, and nothing that made none`, () => {
        const folder = run({ id: `folder-setup:/home/me/shop`, kind: `folder-setup`, state: `done`, sandboxId: `sbx_9` });
        const sync = run({ id: `sync:sbx_7`, kind: `sync`, state: `done` });
        expect(sandboxesMade([], [folder, sync])).toEqual([`sbx_9`]);
        expect(sandboxesMade([run()], [run({ state: `failed` })])).toEqual([]);
        expect(sandboxesMade([run()], [])).toEqual([]);
    });
});
