import { mocked } from "@intentic/testing/bun";
import "@intentic/testing/dom";
import type { HostedOffer, HostedStatus, SandboxSummary } from "@intentic/api-contract";
import type { HostedTierId } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import { type EffectScope, effectScope, ref } from "vue";
import { track } from "../../../app/analytics";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import { MAX_WAKES } from "./machinePower";
import { forgetOperations } from "../../../workbench/operations/operations";
import { forgetHostedWaits, type HostedLaneHost, useHostedLane } from "./useHostedLane";
import { type SetupRowHost, useSetupRow } from "./useSetupRow";

jest.doMock(`../../../app/analytics`, () => ({ track: jest.fn() }));

// Pins the hosted lane headlessly: a provision lands only on the lane, rung and row it was asked for; stepping off the
// rung mid-provision waits only for the platform to take the machine back and ignores the provision's late answer; a
// refused hand-back leaves the rung where it was; the wait's one recovery rebuilds or restarts; and a machine down under
// a waiting reader is started a bounded number of times.

const draft = sandboxSummary({ id: `new`, token: `tok` });
const hostedRow = (over: Partial<SandboxSummary> = {}): SandboxSummary =>
    sandboxSummary({ id: `new`, token: `tok`, hosted: { region: `iad`, warm: true }, ...over });

// Every lane a case stands up is stopped after it, so none of them keeps the shared wall clock armed for the next.
const scopes: EffectScope[] = [];

const stage = (offer: HostedOffer = { enabled: true, remaining: 1 }, project?: string, appTakesProjects = true, tier?: HostedTierId) => {
    const rows: SetupRowHost[`sandbox`] = unstubbed(`sandbox`, { sandboxes: ref([]), select: jest.fn(), remove: jest.fn(async () => undefined) });
    const platform = {
        hostedOffer: jest.fn<HostedLaneHost[`platform`][`hostedOffer`]>(async () => offer),
        hostedStatus: jest.fn(async (_input: { sandboxId: string }): Promise<HostedStatus> => ({ machine: `unknown` })),
        hostedRestart: jest.fn(async (_input: { sandboxId: string }) => ({ ok: true as const })),
        wake: jest.fn(async (_input: { sandboxId: string }) => ({ ok: true as const })),
        hostedProvision: jest.fn(
            async ({ sandboxId }: { sandboxId: string; token: string; project?: string; profile?: string; tier?: HostedTierId }) =>
                hostedRow({ id: sandboxId, hosted: { region: `iad`, warm: false } }),
        ),
    };
    const sandbox = {
        hostedProvision: jest.fn(async (id: string, _token: string) => hostedRow({ id })),
        hostedRelease: jest.fn(async (id: string) => sandboxSummary({ id, token: `tok` })),
    };
    const scope = effectScope();
    scopes.push(scope);
    const { row, hosted } = scope.run(() => {
        const setupRow = useSetupRow({ sandbox: rows, enter: jest.fn(async () => undefined) });
        return {
            row: setupRow,
            hosted: useHostedLane({
                platform: unstubbed<HostedLaneHost[`platform`]>(`platform`, platform),
                sandbox: unstubbed<HostedLaneHost[`sandbox`]>(`sandbox`, sandbox),
                row: setupRow,
                project,
                tier,
                appTakesProjects: () => appTakesProjects,
            }),
        };
    })!;
    hosted.recordOffer({ kind: `answered`, value: offer });
    // Read through a function, since a rung the test just set would otherwise read as that value forever after.
    const rung = () => hosted.machine.value;
    return { platform, sandbox, scope, row, hosted, rung };
};

afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
    forgetOperations();
    forgetHostedWaits();
    jest.setSystemTime();
});

describe(`the hosted offer`, () => {
    it(`states a spent allowance, a full fleet and a switched-off account only while no machine is on the row`, () => {
        const { row, hosted } = stage({ enabled: true, remaining: 0, full: true, suspended: true, hours: { allowance: 40, remaining: 3 } });
        const facts = () => ({ spent: hosted.hostedSpent.value, full: hosted.hostedFull.value, suspended: hosted.hostedSuspended.value });
        expect(facts()).toEqual({ spent: true, full: true, suspended: true });
        expect(hosted.hostedHours.value).toEqual({ allowance: 40, remaining: 3 });
        row.created.value = hostedRow({ daemonUrl: `https://sandbox-abc.sbx.intentic.dev` });
        expect(facts()).toEqual({ spent: false, full: false, suspended: true });
        expect(hosted.hostedHost.value).toBe(`sandbox-abc.sbx.intentic.dev`);
    });
});

/* 2027-01-01: a new account that turned to another tab one second into its first start came back three minutes later to
 * "stopped before it was ready", over a sandbox ready for all but the first thirteen seconds: nothing had been read. */
describe(`the wait's clock`, () => {
    it(`passes no verdict on a stretch nobody read, and does on the same silence once it was read`, async () => {
        const { row, hosted } = stage();
        row.created.value = draft;
        hosted.machine.value = `hosted`;
        const began = Date.parse(`2026-09-23T10:00:00Z`);
        jest.setSystemTime(began);
        await hosted.provisionHosted();
        row.readAt.value = began + 1_000;

        jest.setSystemTime(began + 4 * 60_000);
        row.announced.value = true;
        row.announced.value = false;
        await new Promise((resolve) => setTimeout(resolve, 1_100));
        expect(hosted.hostedWait.value.failure).toBe(undefined);

        row.readAt.value = began + 4 * 60_000;
        expect(hosted.hostedWait.value.failure).toMatchObject({ action: `reboot` });
    });
});

describe(`starting a machine`, () => {
    it(`retains the selected paid tier when handing creation to the platform`, async () => {
        const { platform, sandbox, row, hosted } = stage({ enabled: true, remaining: 1 }, undefined, true, `standard`);
        row.created.value = draft;
        hosted.machine.value = `hosted`;
        expect(await hosted.provisionHosted()).toBe(true);
        expect(platform.hostedProvision.mock.calls).toEqual([[{ sandboxId: `new`, token: `tok`, tier: `standard` }]]);
        expect(platform.hostedOffer.mock.calls).toEqual([[{ tier: `standard` }]]);
        expect(sandbox.hostedProvision).not.toHaveBeenCalled();
    });

    it(`puts one on the row and starts the wait's clock`, async () => {
        const { platform, sandbox, row, hosted } = stage();
        row.created.value = draft;
        hosted.machine.value = `hosted`;
        jest.setSystemTime(new Date(`2026-09-23T10:00:00Z`));
        expect(await hosted.provisionHosted()).toBe(true);
        expect(sandbox.hostedProvision.mock.calls).toEqual([[`new`, `tok`]]);
        expect(row.created.value?.hosted).toEqual({ region: `iad`, warm: true });
        expect(hosted.hostedSince.value).toBe(Date.parse(`2026-09-23T10:00:00Z`));
        expect(hosted.lane.value).toEqual({ kind: `idle`, action: 1, asked: `machine` });
        expect(platform.hostedOffer).toHaveBeenCalledTimes(1);
    });

    // The store's provision names no folder, so a project's machine is asked of the platform with it; the machine boots
    // with that folder as its project.
    it(`asks the platform for a project's machine with its folder, and the store for nobody's`, async () => {
        const { platform, sandbox, row, hosted } = stage({ enabled: true, remaining: 1, projects: true }, `My-App`);
        row.created.value = draft;
        hosted.machine.value = `hosted`;
        expect(await hosted.provisionHosted()).toBe(true);
        expect(platform.hostedProvision.mock.calls).toEqual([[{ sandboxId: `new`, token: `tok`, project: `My-App` }]]);
        expect({ store: sandbox.hostedProvision.mock.calls.length, hosted: row.created.value?.hosted }).toEqual({
            store: 0,
            hosted: { region: `iad`, warm: false },
        });
        expect(hosted.hostedProjects.value).toBe(true);
    });

    // An app from before project syncs would read the hand-over's link as a whole-`/work` sync into the folder, so the
    // platform's word alone holds nothing.
    it(`holds no project for an app that doesn't copy a folder into one, whatever the platform says`, () => {
        const { hosted } = stage({ enabled: true, remaining: 1, projects: true }, `My-App`, false);
        expect(hosted.hostedProjects.value).toBe(false);
    });

    it(`starts nothing without a row of the owner's, or while the lane is busy`, async () => {
        const { sandbox, row, hosted } = stage();
        expect(await hosted.provisionHosted()).toBe(false);
        row.created.value = sandboxSummary({ id: `shared`, token: null, tier: `writer` });
        expect(await hosted.provisionHosted()).toBe(false);
        row.created.value = draft;
        hosted.machine.value = `hosted`;
        const first = hosted.provisionHosted();
        expect(await hosted.provisionHosted()).toBe(false);
        await first;
        expect(sandbox.hostedProvision).toHaveBeenCalledTimes(1);
    });

    it(`holds a refusal for room as a full fleet, apart from the notice`, async () => {
        const { sandbox, row, hosted } = stage();
        row.created.value = draft;
        hosted.machine.value = `hosted`;
        sandbox.hostedProvision.mockRejectedValueOnce(Object.assign(new Error(`no machines`), { status: 503 }));
        expect(await hosted.provisionHosted()).toBe(false);
        expect(hosted.hostedFull.value).toBe(true);
        expect(hosted.hostedError.value).toEqual({ tone: `danger`, title: `Couldn't start a machine for you right now.`, detail: `no machines` });
        await hosted.recheckCapacity();
        expect({ full: hosted.hostedFull.value, error: hosted.hostedError.value }).toEqual({ full: false, error: undefined });
    });

    // An account that signs in only by email, refused a free machine at the press: not a failure to show, but the
    // offer's `needsGoogle` met late, which the setup screen answers with the ways on from there.
    it(`holds a refusal for want of Google as that, with no failure said`, async () => {
        const { sandbox, row, hosted } = stage();
        row.created.value = draft;
        hosted.machine.value = `hosted`;
        sandbox.hostedProvision.mockRejectedValueOnce(
            Object.assign(new Error(`link Google first`), { code: `FORBIDDEN`, data: { reason: `google-required` } }),
        );
        expect(await hosted.provisionHosted()).toBe(false);
        expect({ google: hosted.refusedForGoogle.value, error: hosted.hostedError.value }).toEqual({ google: true, error: undefined });
    });

    it(`reads any other refusal as the failure it is`, async () => {
        const { sandbox, row, hosted } = stage();
        row.created.value = draft;
        hosted.machine.value = `hosted`;
        sandbox.hostedProvision.mockRejectedValueOnce(Object.assign(new Error(`not yours`), { code: `FORBIDDEN`, data: { reason: `suspended` } }));
        expect(await hosted.provisionHosted()).toBe(false);
        expect({ google: hosted.refusedForGoogle.value, error: hosted.hostedError.value?.detail }).toEqual({ google: false, error: `not yours` });
    });
});

// `sandbox_hosted_created` fired zero times from 2026-10-13 while machines were made every week (PostHog, 2026-11-23).
describe(`counting a machine made`, () => {
    const created = () => mocked(track).mock.calls.filter(([event]) => event === `sandbox_hosted_created`);
    beforeEach(() => mocked(track).mockClear());

    it(`counts each machine the platform made once, with its tier`, async () => {
        const free = stage();
        free.row.created.value = draft;
        free.hosted.machine.value = `hosted`;
        await free.hosted.provisionHosted();
        const paid = stage({ enabled: true, remaining: 1 }, undefined, true, `standard`);
        paid.row.created.value = draft;
        paid.row.resuming.value = true;
        paid.hosted.machine.value = `hosted`;
        await paid.hosted.provisionHosted();
        expect(created()).toEqual([
            [`sandbox_hosted_created`, { machine: `hosted`, tier: `free`, resumed: false }],
            [`sandbox_hosted_created`, { machine: `hosted`, tier: `standard`, resumed: true }],
        ]);
    });
});

describe(`stepping off the hosted rung`, () => {
    it(`waits only for the platform to take the machine back, and ignores the provision's late answer`, async () => {
        const { sandbox, row, hosted, rung } = stage();
        const provisioning = Promise.withResolvers<SandboxSummary>();
        sandbox.hostedProvision.mockReturnValueOnce(provisioning.promise);
        row.created.value = draft;
        hosted.machine.value = `hosted`;
        const started = hosted.provisionHosted();
        await hosted.chooseMachine(`mine`);
        expect(sandbox.hostedRelease.mock.calls).toEqual([[`new`]]);
        expect(rung()).toBe(`mine`);
        expect(hosted.lane.value).toEqual({ kind: `idle`, action: 2, asked: `nothing` });
        provisioning.resolve(hostedRow());
        expect(await started).toBe(false);
        expect(row.created.value?.hosted).toBe(null);
    });

    it(`keeps the rung, and asks again next time, when the platform refuses the hand-back`, async () => {
        const { sandbox, row, hosted, rung } = stage();
        row.created.value = draft;
        hosted.machine.value = `hosted`;
        await hosted.provisionHosted();
        row.created.value = draft;
        sandbox.hostedRelease.mockRejectedValueOnce(new Error(`network`));
        await hosted.chooseMachine(`mine`);
        expect(rung()).toBe(`hosted`);
        expect(hosted.lane.value).toEqual({ kind: `idle`, action: 2, asked: `release` });
        expect(hosted.hostedError.value).toEqual({
            tone: `danger`,
            title: `Couldn't remove the machine we started. Try again in a moment.`,
            detail: `network`,
        });
        await hosted.chooseMachine(`mine`);
        expect(sandbox.hostedRelease).toHaveBeenCalledTimes(2);
        expect(rung()).toBe(`mine`);
    });

    it(`asks before handing back a machine the row carries, and moves only once it is gone`, async () => {
        const { sandbox, row, hosted } = stage();
        const after = () => ({ asked: hosted.handBackAsked.value, machine: hosted.machine.value, claimedAt: row.claimedAt.value });
        row.created.value = hostedRow();
        row.claimedAt.value = `2026-09-23T10:00:00Z`;
        hosted.machine.value = `hosted`;
        await hosted.chooseMachine(`mine`);
        expect(after()).toEqual({ asked: true, machine: `hosted`, claimedAt: `2026-09-23T10:00:00Z` });
        expect(sandbox.hostedRelease).not.toHaveBeenCalled();
        await hosted.confirmHandBack();
        expect(after()).toEqual({ asked: false, machine: `mine`, claimedAt: null });
    });
});

describe(`starting it over`, () => {
    it(`restarts the machine that is there, forgetting what it said`, async () => {
        const { platform, row, hosted } = stage();
        row.created.value = hostedRow();
        row.announced.value = true;
        hosted.machine.value = `hosted`;
        await hosted.restartHosted();
        expect(platform.hostedRestart.mock.calls).toEqual([[{ sandboxId: `new` }]]);
        expect(row.announced.value).toBe(false);
        expect(hosted.lane.value).toEqual({ kind: `idle`, action: 1, asked: `nothing` });
    });
});

describe(`a machine down under a waiting reader`, () => {
    const waiting = (reading: HostedStatus[`machine`]) => {
        jest.setSystemTime(new Date(`2026-09-23T10:00:00Z`));
        const staged = stage();
        staged.row.created.value = hostedRow();
        staged.hosted.resumeHosted();
        staged.platform.hostedStatus.mockResolvedValue({ machine: reading });
        return staged;
    };

    it(`is started at most three times, thirty seconds apart`, async () => {
        const { platform, hosted } = waiting(`stopped`);
        const poll = async (at: number): Promise<void> => {
            jest.setSystemTime(new Date(at));
            for (let read = 0; read < 4; read += 1) {
                await hosted.readMachine(`new`, hosted.lane.value.action);
            }
        };
        const start = Date.parse(`2026-09-23T10:00:00Z`);
        await poll(start);
        await poll(start + 10_000);
        expect(platform.wake).toHaveBeenCalledTimes(1);
        for (let at = start + 30_000; at <= start + 300_000; at += 30_000) {
            await poll(at);
        }
        expect(platform.wake).toHaveBeenCalledTimes(MAX_WAKES);
    });

    it(`is left alone for a reader who stepped over to their own computer`, async () => {
        const { platform, hosted } = waiting(`stopped`);
        hosted.machine.value = `mine`;
        await hosted.readMachine(`new`, hosted.lane.value.action);
        expect(platform.wake).not.toHaveBeenCalled();
    });

    it(`ignores a reading asked before the lane moved on`, async () => {
        const { platform, hosted } = waiting(`stopped`);
        const asked = hosted.lane.value.action;
        await hosted.restartHosted();
        await hosted.readMachine(`new`, asked);
        expect(platform.wake).not.toHaveBeenCalled();
    });
});

describe(`leaving the page`, () => {
    it(`drops a provision's answer that lands after it`, async () => {
        const { sandbox, scope, row, hosted } = stage();
        const provisioning = Promise.withResolvers<SandboxSummary>();
        sandbox.hostedProvision.mockReturnValueOnce(provisioning.promise);
        row.created.value = draft;
        hosted.machine.value = `hosted`;
        const started = hosted.provisionHosted();
        scope.stop();
        provisioning.resolve(hostedRow());
        expect(await started).toBe(false);
        expect(row.created.value).toEqual(draft);
    });
});

describe(`coming back to the row`, () => {
    it(`goes on counting a wait the reader left mid-boot, and forgets one that ended in a check-in`, () => {
        jest.setSystemTime(new Date(`2026-09-23T10:00:00Z`));
        const first = stage();
        first.row.created.value = hostedRow();
        first.hosted.resumeHosted();
        first.scope.stop();

        jest.setSystemTime(new Date(`2026-09-23T10:04:00Z`));
        const again = stage();
        again.row.created.value = hostedRow();
        again.hosted.resumeHosted();
        expect(again.hosted.hostedSince.value).toBe(Date.parse(`2026-09-23T10:00:00Z`));
        again.row.announced.value = true;
        again.scope.stop();

        const later = stage();
        later.row.created.value = hostedRow();
        later.hosted.resumeHosted();
        expect(later.hosted.hostedSince.value).toBe(Date.parse(`2026-09-23T10:04:00Z`));
    });

    it(`finds a start-over still out busy, and its failure once it lands`, async () => {
        const first = stage();
        const restarting = Promise.withResolvers<{ ok: true }>();
        first.platform.hostedRestart.mockReturnValueOnce(restarting.promise);
        first.row.created.value = hostedRow();
        first.hosted.machine.value = `hosted`;
        const asked = first.hosted.restartHosted();
        first.scope.stop();

        const again = stage();
        again.row.created.value = hostedRow();
        expect(again.hosted.hostedBusy.value).toBe(true);
        await again.hosted.restartHosted();
        expect(again.platform.hostedRestart).not.toHaveBeenCalled();

        restarting.reject(new Error(`machine gone`));
        await asked;
        expect(again.hosted.hostedBusy.value).toBe(false);
        expect(again.hosted.hostedError.value).toEqual({
            tone: `danger`,
            title: `Couldn't start it over. Try again in a moment.`,
            detail: `machine gone`,
        });
    });
});
