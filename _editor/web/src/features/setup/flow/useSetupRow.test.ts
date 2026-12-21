import { mocked } from "@intentic/testing/bun";
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { effectScope, nextTick, ref } from "vue";
import { track } from "../../../app/analytics";
import { settingUp, startSettingUpRelease } from "../../../models/sandbox/live/settingUp";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import { type SetupRowHost, useSetupRow } from "./useSetupRow";

jest.doMock(`../../../app/analytics`, () => ({ track: jest.fn() }));

// Pins the row this visit sets up: created under the next free name once at a time, failing into a notice rather than a
// throw, a check-in baseline that follows the row, a connection that selects before entering and enters only once the
// row needs nothing more, and a draft discarded only while this visit minted it and nothing committed it.

const stage = (existing: readonly SandboxSummary[] = [], name?: string, handOff?: SetupRowHost[`handOff`]) => {
    const sandbox = {
        sandboxes: ref<SandboxSummary[]>([...existing]),
        create: jest.fn(async (named: string) => sandboxSummary({ id: `new`, name: named })),
        select: jest.fn((_id: string) => undefined),
        remove: jest.fn(async (_id: string) => undefined),
    } satisfies SetupRowHost[`sandbox`];
    const enter = jest.fn(async () => undefined);
    const row = effectScope().run(() => useSetupRow({ sandbox, enter, name, handOff }))!;
    return { sandbox, enter, row };
};

describe(`the row this visit sets up`, () => {
    it(`creates one under the next free name, as a draft of this visit`, async () => {
        const { sandbox, row } = stage([sandboxSummary({ id: `s1`, name: `workspace` })]);
        await row.autoCreate();
        expect(sandbox.create.mock.calls).toEqual([[`workspace-2`]]);
        expect(row.created.value?.id).toBe(`new`);
        expect([row.createdHere.value, row.creating.value]).toEqual([true, false]);
    });

    it(`names one made for a project after its folder, numbered past a name already taken`, async () => {
        const { sandbox, row } = stage([sandboxSummary({ id: `s1`, name: `My App` })], `My App`);
        await row.autoCreate();
        expect(sandbox.create.mock.calls).toEqual([[`My App-2`]]);
    });

    it(`creates only once while a create is in flight`, async () => {
        const { sandbox, row } = stage();
        const first = row.autoCreate();
        await row.autoCreate();
        await first;
        expect(sandbox.create).toHaveBeenCalledTimes(1);
    });

    it(`says why a create failed, and leaves no draft behind`, async () => {
        const { sandbox, row } = stage();
        sandbox.create.mockRejectedValueOnce(new Error(`quota reached`));
        await row.autoCreate();
        expect(row.error.value).toEqual({ tone: `danger`, title: `Could not create your sandbox.`, detail: `quota reached` });
        expect({ created: row.created.value, createdHere: row.createdHere.value }).toEqual({ created: null, createdHere: false });
    });

    it(`dates check-ins from the row's last boot whenever the row changes`, async () => {
        const { row } = stage();
        expect(row.baseline.value).toBe(null);
        row.created.value = sandboxSummary({ id: `s2`, lastSeenAt: `2026-09-23T10:00:00Z` });
        await nextTick();
        expect(row.baseline.value).toBe(`2026-09-23T10:00:00Z`);
    });

    it(`selects the row it connected before opening the workspace`, async () => {
        const { sandbox, enter, row } = stage();
        await row.connected(`s1`, { attached: true });
        expect(sandbox.select.mock.calls).toEqual([[`s1`]]);
        expect(enter).toHaveBeenCalledTimes(1);
        expect(row.finished.value).toBe(true);
    });

    // A hosted project's folder reaches the app before its workspace opens: until it has, the page
    // stays, and the next check-in reading asks again.
    it(`opens the workspace only once the row's hand-off has gone through`, async () => {
        const handOff = jest.fn(async (_id: string) => false);
        const { sandbox, enter, row } = stage([], undefined, handOff);
        await row.connected(`s1`);
        const seen = () => ({ asked: handOff.mock.calls.length, entered: enter.mock.calls.length, finished: row.finished.value });
        expect({ ...seen(), selected: sandbox.select.mock.calls }).toEqual({ asked: 1, entered: 0, finished: false, selected: [[`s1`]] });
        handOff.mockResolvedValueOnce(true);
        await row.connected(`s1`);
        expect(seen()).toEqual({ asked: 2, entered: 1, finished: true });
        expect(handOff.mock.calls).toEqual([[`s1`], [`s1`]]);
    });
});

// The funnel's milestone, per lane: a machine of ours and the reader's own were one event that could not be told apart.
// And the row is "being set up here" until its check-in is counted, which is what lets product analytics count it while
// its own analytics switch cannot be read yet (models/sandbox/live/settingUp.ts).
describe(`the check-in it counts`, () => {
    beforeEach(() => mocked(track).mockClear());

    it(`says a machine of ours connected as hosted, and the reader's own as own`, async () => {
        const hosted = stage();
        hosted.row.created.value = sandboxSummary({ id: `s1`, hosted: { region: `iad`, warm: true } });
        await hosted.row.connected(`s1`);
        const own = stage();
        own.row.created.value = sandboxSummary({ id: `s2` });
        await own.row.connected(`s2`, { attached: true });
        expect(mocked(track).mock.calls).toEqual([
            [`sandbox_connected`, { resuming: false, machine: `hosted` }],
            [`sandbox_connected`, { resuming: false, machine: `own`, attached: true }],
        ]);
    });

    it(`holds the row as being set up here from the moment it exists until its check-in is counted`, async () => {
        const { row } = stage();
        expect(settingUp(`s3`)).toBe(false);
        row.created.value = sandboxSummary({ id: `s3`, hosted: { region: `iad`, warm: true } });
        await nextTick();
        expect(settingUp(`s3`)).toBe(true);
        mocked(track).mockImplementationOnce(() => expect(settingUp(`s3`)).toBe(true));
        await row.connected(`s3`);
        await nextTick();
        expect(mocked(track)).toHaveBeenCalledTimes(1);
        expect(settingUp(`s3`)).toBe(false);
    });

    // The machine goes on booting when the page that pressed it closes (the add dialog on a phone, say): the row stays
    // "being set up here", and is let go of once its sandbox answers, when its own switch can be read.
    it(`lets go of a row it walked away from, keeps one whose page went, and lets that one go once it answers`, async () => {
        const scope = effectScope();
        const sandbox = {
            sandboxes: ref<SandboxSummary[]>([]),
            create: jest.fn(async (named: string) => sandboxSummary({ id: `new`, name: named })),
            select: jest.fn((_id: string) => undefined),
            remove: jest.fn(async (_id: string) => undefined),
        } satisfies SetupRowHost[`sandbox`];
        const answering = ref<ReadonlySet<string>>(new Set());
        const release = effectScope();
        release.run(() => startSettingUpRelease((id) => answering.value.has(id)));
        const row = scope.run(() => useSetupRow({ sandbox, enter: jest.fn(async () => undefined) }))!;
        row.created.value = sandboxSummary({ id: `s4` });
        await nextTick();
        row.created.value = sandboxSummary({ id: `s5` });
        await nextTick();
        expect([settingUp(`s4`), settingUp(`s5`)]).toEqual([false, true]);
        // Answering while its page still follows it: the page counts the check-in, and lets go then.
        answering.value = new Set([`s5`]);
        await nextTick();
        expect(settingUp(`s5`)).toBe(true);
        answering.value = new Set();
        scope.stop();
        await nextTick();
        expect(settingUp(`s5`)).toBe(true);
        answering.value = new Set([`s5`]);
        await nextTick();
        expect(settingUp(`s5`)).toBe(false);
        release.stop();
    });
});

describe(`a draft`, () => {
    it(`is discarded, with its platform row, when this visit minted it and nothing committed it`, async () => {
        const { sandbox, row } = stage();
        await row.autoCreate();
        void row.discardDraft(false);
        expect(sandbox.remove.mock.calls).toEqual([[`new`]]);
        expect({ created: row.created.value, createdHere: row.createdHere.value }).toEqual({ created: null, createdHere: false });
    });

    it(`swallows a failed delete, since whoever discards it is already leaving`, async () => {
        const { sandbox, row } = stage();
        sandbox.remove.mockRejectedValueOnce(new Error(`offline`));
        await row.autoCreate();
        // Signing out awaits it, and a delete that failed must not keep the reader signed in.
        await expect(row.discardDraft(false)).resolves.toBeUndefined();
        expect(sandbox.remove).toHaveBeenCalledTimes(1);
    });
});

describe(`walking away`, () => {
    it(`forgets what the old machine said about itself`, () => {
        const { row } = stage();
        const said = () => ({ boot: row.bootReport.value, refusal: row.announceRefusal.value, announced: row.announced.value });
        row.bootReport.value = { reach: `reachable`, at: `2026-09-23T10:00:00Z` };
        row.announceRefusal.value = { announced: `old.example.dev`, expected: `new.example.dev` };
        row.announced.value = true;
        row.forgetBoot();
        expect(said()).toEqual({ boot: null, refusal: null, announced: false });
    });

    it(`forgets the row, its notice and its claim for another`, () => {
        const { row } = stage();
        const held = () => ({ created: row.created.value, resuming: row.resuming.value, error: row.error.value, claimedAt: row.claimedAt.value });
        row.created.value = sandboxSummary({ id: `s1` });
        row.resuming.value = true;
        row.error.value = { tone: `danger`, title: `nope` };
        row.claimedAt.value = `2026-09-23T10:00:00Z`;
        row.forget();
        expect(held()).toEqual({ created: null, resuming: false, error: null, claimedAt: null });
    });
});
