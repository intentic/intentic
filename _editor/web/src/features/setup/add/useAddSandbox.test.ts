import "@intentic/testing/dom";
import type { AddressOffer, HostedOffer, SandboxSummary, SetupCode } from "@intentic/api-contract";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { computed, type EffectScope, effectScope, ref } from "vue";
import { listedDevice } from "../../../testing/listedDevice";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import { forgetOperations } from "../../../workbench/operations/operations";
import type { AttachOutcome } from "../setupAttach";

// Adding a sandbox from the dialog: it offers what starts in one press (this computer in the app, a connected machine, a
// machine of ours with room) and, under "More ways", a command for a server and an address already answering; makes the
// row only on the press (an address's only once it let this account in), hands it where it was picked with a fresh
// code, deletes a row whose start was refused before reaching a machine, and keeps one a machine already has.

const relays = ref<{ sandboxId: string; devices: Device[] }[]>([]);
jest.doMock(`../../sandbox/live/useDeviceRelays`, () => ({
    useDeviceRelays: () => ({ relays: computed(() => relays.value), looking: ref(false), look: jest.fn(async () => {}) }),
}));
const manageDeviceSandbox = jest.fn(async (..._args: unknown[]) => `Set up.`);
jest.doMock(`../../../models/sandbox/devices/useDevices`, () => ({ manageDeviceSandbox }));
jest.doMock(`../../../app/analytics`, () => ({ track: jest.fn() }));

const { ATTACH, COMMAND, HOSTED, nameProblem, pickOf, useAddSandbox } = await import("./useAddSandbox");
const { HERE } = await import("../flow/useSetupOnMachine");

interface World {
    readonly rows?: readonly SandboxSummary[];
    readonly hosted?: HostedOffer;
    readonly address?: AddressOffer;
    readonly inApp?: boolean;
    readonly machines?: readonly Device[];
    readonly setupCode?: Error;
    readonly provision?: Error;
    readonly probe?: AttachOutcome;
    // How long each minted code lives, as the platform's SETUP_CODE_TTL_MS; codes that never run out otherwise.
    readonly codeTtlMs?: number;
    // The platform's answer to Create, held until this settles; at once otherwise.
    readonly createHeld?: Promise<void>;
}

const scopes: EffectScope[] = [];

const stage = (world: World = {}) => {
    relays.value = world.machines === undefined ? [] : [{ sandboxId: `live`, devices: [...world.machines] }];
    const sandboxes = ref<SandboxSummary[]>([...(world.rows ?? [sandboxSummary({ id: `live`, name: `workspace`, lastSeenAt: `2026-10-22T08:00:00Z` })])]);
    const create = jest.fn(async (name: string) => {
        await world.createHeld;
        return sandboxSummary({ id: `new`, name, token: `tok` });
    });
    const remove = jest.fn(async (_id: string) => undefined);
    const select = jest.fn((_id: string) => undefined);
    const hostedProvision = jest.fn(async (id: string, _token: string) => {
        if (world.provision !== undefined) {
            throw world.provision;
        }
        return sandboxSummary({ id, token: `tok`, hosted: { region: `iad`, warm: true } });
    });
    let minted = 0;
    const hostedRelease = jest.fn(async (id: string) => sandboxSummary({ id, name: id, token: `tok` }));
    const refresh = jest.fn(async () => sandboxes.value);
    const platform = {
        hostedOffer: jest.fn(async () => world.hosted ?? { enabled: true, remaining: 1 }),
        addressOffer: jest.fn(async () => world.address ?? { enabled: true }),
        setupCode: jest.fn(async ({ sandboxId }: { sandboxId: string }): Promise<SetupCode> => {
            if (world.setupCode !== undefined) {
                throw world.setupCode;
            }
            minted += 1;
            const ttl = world.codeTtlMs;
            return {
                code: minted === 1 ? `code-${sandboxId}` : `code-${sandboxId}-${minted}`,
                hostname: `sandbox-abc.sbx.test`,
                expiresAt: ttl === undefined ? `later` : new Date(Date.now() + ttl).toISOString(),
            };
        }),
        hostedStatus: jest.fn(async () => ({ machine: `started` as const })),
    };
    const openDesktopLink = jest.fn((_link: string) => undefined);
    const enter = jest.fn(async () => undefined);
    const attach = jest.fn(async (_id: string, _url: string) => undefined);
    const probe = jest.fn(async (): Promise<AttachOutcome> => world.probe ?? { kind: `ok` });
    const listHere = jest.fn((_sandboxId: string) => undefined);
    const scope = effectScope();
    scopes.push(scope);
    const add = scope.run(() =>
        useAddSandbox({
            sandbox: unstubbed<Parameters<typeof useAddSandbox>[0][`sandbox`]>(`sandbox`, {
                sandboxes,
                create,
                select,
                remove,
                hostedProvision,
                hostedRelease,
                refresh,
                attach,
            }),
            platform: unstubbed<Parameters<typeof useAddSandbox>[0][`platform`]>(`platform`, platform),
            inApp: () => world.inApp ?? false,
            machines: () => true,
            buildsFromCheckout: false,
            platformUrl: undefined,
            mobile: ref(false),
            openDesktopLink,
            warmCredential: jest.fn(async () => undefined),
            enter,
            getIdToken: jest.fn(async () => `id-token`),
            probe,
            listHere,
        }),
    )!;
    return { add, create, remove, hostedProvision, hostedRelease, refresh, platform, openDesktopLink, enter, sandboxes, attach, probe, listHere };
};

const rog = listedDevice({ key: `rog`, label: `rog`, hostId: `rog`, online: true, manages: true, sandboxes: [] });

afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
    relays.value = [];
    manageDeviceSandbox.mockClear();
    forgetOperations();
});

describe(`what it offers`, () => {
    it(`names the next free sandbox and offers this computer first in the app, then each machine, then one of ours`, async () => {
        const { add } = stage({ inApp: true, machines: [rog] });
        await add.read();
        expect({ name: add.name.value, offered: add.options.value.map((option) => option.value), pick: add.pick.value }).toEqual({
            name: `workspace-2`,
            offered: [HERE, `rog`, HOSTED],
            pick: HERE,
        });
    });

    // A machine's OS is its mark, its words the hover's: they wrapped every row onto two lines (2026-12-09).
    it(`says what each place is: a machine's engine under its OS mark, the hours a machine of ours has left, and what the other ways do`, async () => {
        const described = listedDevice({
            key: `omen`,
            label: `omen`,
            hostId: `omen`,
            online: true,
            manages: true,
            sandboxes: [],
            facts: { os: `Windows 11 Pro (26100)`, arch: `x64`, shell: `pwsh`, home: `C:\\Users\\me`, roots: [], engine: { memoryBytes: 32 * 1024 ** 3, cpus: 16 } },
        });
        const { add } = stage({ machines: [described, rog], hosted: { enabled: true, remaining: 1, hours: { allowance: 40, remaining: 12 } } });
        await add.read();
        expect(
            [...add.options.value, ...add.moreOptions.value].map((option) => [option.label, option.tag, option.note, option.hint, option.mark?.icon]),
        ).toEqual([
            [`omen`, undefined, `32 GiB · 16 cores`, `Windows 11 Pro`, `windows`],
            [`rog`, undefined, `Connected machine`, undefined, `desktop`],
            [`Intentic machine`, `Always on`, `In our cloud · 12 hours left this month`, undefined, undefined],
            [`A command for a server`, undefined, `Run one command on your server`, undefined, undefined],
            [`One already running`, undefined, `Connect it by its address`, undefined, undefined],
        ]);
    });

    it(`offers no this computer in a browser, and no machine of ours once the account has none left, saying why`, async () => {
        const { add } = stage({ machines: [rog], hosted: { enabled: true, remaining: 0 } });
        await add.read();
        expect({ offered: add.options.value.map((option) => option.value), why: add.hostedProblem.value }).toEqual({ offered: [`rog`], why: `occupied` });
    });

    // A returning visitor asking for a cloud sandbox has one already: the form names it, so the way on is a press into it.
    it(`names the reader's own cloud sandbox that holds the free machine, and nobody else's`, async () => {
        const mine = sandboxSummary({ id: `cloud`, name: `my-app`, tier: `owner`, lastSeenAt: `2026-11-20T08:00:00Z`, hosted: { region: `iad`, warm: true } });
        const shared = sandboxSummary({ id: `theirs`, name: `team`, tier: `maintainer`, lastSeenAt: `2026-11-22T08:00:00Z`, hosted: { region: `iad`, warm: true } });
        const held = stage({ rows: [shared, mine], hosted: { enabled: true, remaining: 0 } });
        await held.add.read();
        expect(held.add.hostedHeldBy.value?.id).toBe(`cloud`);
        const free = stage({ rows: [mine], hosted: { enabled: true, remaining: 1 } });
        await free.add.read();
        expect(free.add.hostedHeldBy.value).toBeUndefined();
    });

    it(`says a machine of ours waits on a Google sign-in rather than offering one that would be refused`, async () => {
        const { add } = stage({ hosted: { enabled: true, remaining: 1, needsGoogle: true } });
        await add.read();
        expect({ offered: add.options.value.map((option) => option.value), why: add.hostedProblem.value }).toEqual({ offered: [], why: `google` });
    });

    it(`offers more ways beside them: a command where the platform mints addresses, and an address always`, async () => {
        const minted = stage();
        await minted.add.read();
        const none = stage({ address: { enabled: false } });
        await none.add.read();
        expect([minted.add.moreOptions.value.map((option) => option.value), none.add.moreOptions.value.map((option) => option.value)]).toEqual([
            [COMMAND, ATTACH],
            [ATTACH],
        ]);
    });

    it(`picks a more way when nothing starts in one press`, async () => {
        const { add } = stage({ hosted: { enabled: false, remaining: 0 } });
        await add.read();
        expect(add.pick.value).toBe(COMMAND);
    });

    it(`offers nothing that needs a code where the platform mints no addresses`, async () => {
        const { add } = stage({ inApp: true, machines: [rog], address: { enabled: false } });
        await add.read();
        expect(add.options.value.map((option) => option.value)).toEqual([HOSTED]);
    });

    it(`picks nothing until the offers are read, rather than the address that is always offered`, async () => {
        const { add } = stage({ inApp: true });
        const before = { pick: add.pick.value, blocked: add.blocked.value };
        await add.read();
        expect({ before, after: add.pick.value }).toEqual({ before: { pick: undefined, blocked: true }, after: HERE });
    });

    it(`keeps a pick only while it is on offer`, () => {
        const options = [
            { value: `rog`, label: `rog`, icon: `server` as const },
            { value: HOSTED, label: `Intentic`, icon: `cloud` as const },
        ];
        expect([pickOf(HOSTED, options), pickOf(`omen`, options), pickOf(undefined, [])]).toEqual([HOSTED, `rog`, undefined]);
    });

    // A reader who came for the cloud with an address outside Google's found a server's command picked and Create lit.
    it(`picks nothing by itself while the free machine waits on a Google sign-in, and still keeps a pick of the reader's`, () => {
        const ways = [{ value: COMMAND, label: `A command`, icon: `terminal` as const }];
        expect([pickOf(undefined, [], ways, true), pickOf(COMMAND, [], ways, true), pickOf(undefined, [], ways)]).toEqual([undefined, COMMAND, COMMAND]);
    });

    it(`refuses an empty name and one the platform would`, () => {
        expect([nameProblem(`  `) !== undefined, nameProblem(`x`.repeat(61)) !== undefined, nameProblem(` storefront `)]).toEqual([true, true, undefined]);
    });
});

describe(`the press`, () => {
    it(`makes the row under the typed name and hands this computer's app a fresh code for it`, async () => {
        const { add, create, openDesktopLink } = stage({ inApp: true });
        await add.read();
        add.name.value = ` storefront `;
        await add.create();
        const link = new URL(openDesktopLink.mock.calls[0]?.[0] ?? ``);
        expect({
            made: create.mock.calls.map(([name]) => name),
            started: add.started.value?.kind,
            code: link.searchParams.get(`code`),
            sandbox: link.searchParams.get(`sandbox`),
            name: link.searchParams.get(`name`),
        }).toEqual({ made: [`storefront`], started: `here`, code: `code-new`, sandbox: `new`, name: `storefront` });
    });

    it(`sets it up on the machine picked, through the sandbox that reaches it, with the row's code`, async () => {
        const { add } = stage({ machines: [rog] });
        await add.read();
        add.pick.value = `rog`;
        await add.create();
        expect({ started: add.started.value?.kind, call: manageDeviceSandbox.mock.calls[0]?.slice(0, 3) }).toEqual({
            started: `machine`,
            call: [`rog`, `sandbox-abc`, `create`],
        });
    });

    it(`starts a machine of ours on the row`, async () => {
        const { add, hostedProvision } = stage({ hosted: { enabled: true, remaining: 1 } });
        await add.read();
        await add.create();
        expect({ started: add.started.value?.kind, provisioned: hostedProvision.mock.calls.map(([id]) => id) }).toEqual({
            started: `hosted`,
            provisioned: [`new`],
        });
    });

    it(`deletes the row and brings the form back when no code could be minted for it`, async () => {
        const { add, remove } = stage({ machines: [rog], setupCode: new Error(`down`) });
        await add.read();
        await add.create();
        expect({ started: add.started.value, removed: remove.mock.calls.map(([id]) => id), error: add.error.value !== null }).toEqual({
            started: undefined,
            removed: [`new`],
            error: true,
        });
    });

    it(`deletes the row when the machine of ours is refused`, async () => {
        const { add, remove } = stage({ provision: new Error(`no`) });
        await add.read();
        await add.create();
        expect({ started: add.started.value, removed: remove.mock.calls.map(([id]) => id), error: add.error.value !== null }).toEqual({
            started: undefined,
            removed: [`new`],
            error: true,
        });
    });

    it(`keeps the row a machine already has when its run fails, for the same press again`, async () => {
        manageDeviceSandbox.mockRejectedValueOnce(new Error(`docker is not running`));
        const { add, remove } = stage({ machines: [rog] });
        await add.read();
        await add.create();
        expect({ started: add.started.value?.kind, failed: add.onMachine.run.failure.value !== undefined, removed: remove.mock.calls.length }).toEqual({
            started: `machine`,
            failed: true,
            removed: 0,
        });
        await add.retry();
        expect({ calls: manageDeviceSandbox.mock.calls.length, failed: add.onMachine.run.failure.value !== undefined }).toEqual({ calls: 2, failed: false });
    });

    it(`makes nothing for a name it refuses`, async () => {
        const { add, create } = stage({ machines: [rog] });
        await add.read();
        add.name.value = ``;
        await add.create();
        expect(create).not.toHaveBeenCalled();
    });

    it(`hands the row over once it reports in, and only once while the dialog stays up over its first start`, async () => {
        jest.useFakeTimers();
        try {
            const { add, enter, sandboxes } = stage({ machines: [rog] });
            await add.read();
            await add.create();
            sandboxes.value = [...sandboxes.value, sandboxSummary({ id: `new`, name: `workspace-2`, token: `tok`, lastSeenAt: `2026-10-22T09:00:00Z` })];
            for (let reading = 0; reading < 4; reading += 1) {
                await advanceTimersByTimeAsync(3_000);
            }
            expect(enter).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
        }
    });
});

// A setup of the reader's own left unfinished, finished on Home in the desktop app (features/home/newSandbox/).
describe(`finishing a setup left unfinished`, () => {
    const unfinished = sandboxSummary({ id: `old`, name: `targowisko`, token: `tok`, lastSeenAt: null });

    it(`makes no row, and hands this computer's app a fresh code for the one it has`, async () => {
        const { add, create, openDesktopLink } = stage({ inApp: true, rows: [unfinished] });
        await add.resume(unfinished);
        const link = new URL(openDesktopLink.mock.calls[0]?.[0] ?? ``);
        expect({
            made: create.mock.calls.length,
            started: add.started.value?.kind,
            created: add.created.value?.id,
            sandbox: link.searchParams.get(`sandbox`),
            name: link.searchParams.get(`name`),
            code: link.searchParams.get(`code`),
        }).toEqual({ made: 0, started: `here`, created: `old`, sandbox: `old`, name: `targowisko`, code: `code-old` });
    });

    // "Check setup" on a sandbox that went quiet: its computer may only be off, so this one is not handed its install.
    it(`shows the command for one that has connected before, rather than starting a second copy on this computer`, async () => {
        const quiet = sandboxSummary({ id: `old`, name: `targowisko`, token: `tok`, lastSeenAt: `2026-12-01T08:00:00Z` });
        const { add, create, openDesktopLink } = stage({ inApp: true, rows: [quiet] });
        await add.resume(quiet);
        expect({
            made: create.mock.calls.length,
            started: add.started.value?.kind,
            command: add.command.step.selectedCommand.value.includes(`code-old`),
            handed: openDesktopLink.mock.calls.length,
        }).toEqual({ made: 0, started: `command`, command: true, handed: 0 });
    });

    it(`still hands this computer's app the one its machine reported removed`, async () => {
        const removed = sandboxSummary({ id: `old`, name: `targowisko`, token: `tok`, lastSeenAt: `2026-12-01T08:00:00Z`, removedAt: `2026-12-02T08:00:00Z` });
        const { add, openDesktopLink } = stage({ inApp: true, rows: [removed] });
        await add.resume(removed);
        expect({ started: add.started.value?.kind, handed: openDesktopLink.mock.calls.length }).toEqual({ started: `here`, handed: 1 });
    });

    // Asked for by name (the failure mail's "start on our servers"), so a refusal is said and pressed again, never
    // answered with a command for a terminal.
    it(`starts one of ours where that was asked for, and asks for it again after the fleet was full`, async () => {
        const { add, hostedProvision, platform } = stage({ rows: [unfinished] });
        hostedProvision.mockRejectedValueOnce(Object.assign(new Error(`full`), { code: `SERVICE_UNAVAILABLE` }));
        await add.resume(unfinished, `hosted`);
        expect({ started: add.started.value, error: add.error.value !== null }).toEqual({ started: undefined, error: true });

        await add.resume(unfinished, `hosted`);
        expect({ started: add.started.value?.kind, provisioned: hostedProvision.mock.calls.length, codes: platform.setupCode.mock.calls.length }).toEqual({
            started: `hosted`,
            provisioned: 2,
            codes: 0,
        });
    });

    it(`says the fleet is full where one of ours was asked for and none is left`, async () => {
        const { add, hostedProvision, platform } = stage({ rows: [unfinished], hosted: { enabled: true, remaining: 1, full: true } });
        await add.resume(unfinished, `hosted`);
        expect(add.started.value).toBeUndefined();
        expect(add.error.value).toMatchObject({ tone: `warning` });
        expect({ provisioned: hostedProvision.mock.calls.length, codes: platform.setupCode.mock.calls.length }).toEqual({ provisioned: 0, codes: 0 });
    });

    it(`keeps the row, and says why, when no code could be minted for it`, async () => {
        const { add, remove } = stage({ inApp: true, rows: [unfinished], setupCode: new Error(`down`) });
        await add.resume(unfinished);
        expect({ started: add.started.value, removed: remove.mock.calls.length, error: add.error.value !== null, created: add.created.value?.id }).toEqual({
            started: undefined,
            removed: 0,
            error: true,
            created: `old`,
        });
    });
});

// The wait's "Start over" on a machine made with a wrong address hands it back and asks for another. Refused, the page
// stood on "Starting the machine" with nothing starting and nothing to press.
describe(`a machine of ours started over that the platform will not give again`, () => {
    it(`says why and leaves the press to try again, keeping the row`, async () => {
        jest.useFakeTimers();
        try {
            const wrong = sandboxSummary({
                id: `old`,
                name: `targowisko`,
                token: `tok`,
                hosted: { region: `iad`, warm: true },
                announceRefusal: { announced: `other.example.dev`, expected: `sandbox-abc.sbx.test` },
            });
            const { add, hostedProvision, hostedRelease, remove } = stage({ rows: [wrong], provision: new Error(`down`) });
            await add.resume(wrong);
            await advanceTimersByTimeAsync(3_000);
            expect(add.hostedWait.value.failure?.action).toBe(`remake`);

            await add.restartHosted();
            expect({
                released: hostedRelease.mock.calls.length,
                provisioned: hostedProvision.mock.calls.length,
                started: add.started.value,
                error: add.error.value !== null,
                removed: remove.mock.calls.length,
            }).toEqual({ released: 1, provisioned: 1, started: undefined, error: true, removed: 0 });
        } finally {
            jest.useRealTimers();
        }
    });
});

// Every wait ends on the platform saying the row reported in; offline, the page only span.
it(`says while the platform cannot be asked about the row, and stops once it answers`, async () => {
    jest.useFakeTimers();
    try {
        const { add, refresh } = stage({ machines: [rog] });
        await add.read();
        await add.create();
        refresh.mockRejectedValueOnce(new Error(`offline`));
        await advanceTimersByTimeAsync(3_000);
        expect(add.unheard.value).toContain(`Can't reach the platform`);
        await advanceTimersByTimeAsync(3_000);
        expect(add.unheard.value).toBeUndefined();
    } finally {
        jest.useRealTimers();
    }
});

describe(`a command for a server`, () => {
    it(`makes the row under the typed name, mints its code and shows the command, handing nothing to the app`, async () => {
        const { add, create, openDesktopLink } = stage({ inApp: true });
        await add.read();
        add.name.value = `rack`;
        add.pick.value = COMMAND;
        await add.create();
        expect({
            made: create.mock.calls.map(([name]) => name),
            started: add.started.value?.kind,
            ready: add.command.commandReady.value,
            command: add.command.step.selectedCommand.value.includes(`code-new`),
            handed: openDesktopLink.mock.calls.length,
        }).toEqual({ made: [`rack`], started: `command`, ready: true, command: true, handed: 0 });
    });
});

// A code lives 30 minutes; the command on the page kept the one it was minted with past that, so a reader back from a
// long install copied a command the platform could only refuse (2026-10-23).
describe(`a command whose code runs out`, () => {
    const TTL = 30 * 60_000;
    // The first code minted, and not a later one that begins with it.
    const FIRST_CODE = /code-new(?![-\w])/u;
    const commandOnPage = async (world: World = {}) => {
        const staged = stage({ codeTtlMs: TTL, ...world });
        await staged.add.read();
        staged.add.pick.value = COMMAND;
        await staged.add.create();
        return staged;
    };

    it(`copies a fresh code once the one it was minted with has run out`, async () => {
        jest.useFakeTimers();
        try {
            const { add, platform } = await commandOnPage();
            expect(add.command.step.selectedCommand.value).toMatch(FIRST_CODE);

            await advanceTimersByTimeAsync(TTL + 60_000);

            expect(platform.setupCode).toHaveBeenCalledTimes(2);
            expect(platform.setupCode.mock.calls[1]?.[0]).toMatchObject({ sandboxId: `new` });
            // What the copy button copies now: the fresh code, and none of the one the platform would refuse.
            expect(add.command.step.selectedCommand.value).toContain(`code-new-2`);
            expect(add.command.step.selectedCommand.value).not.toMatch(FIRST_CODE);
            expect(add.renewal.stale.value).toBe(false);
        } finally {
            jest.useRealTimers();
        }
    });

    it(`leaves a run-out code a machine already claimed alone, since its run reports under it`, async () => {
        jest.useFakeTimers();
        try {
            const { add, platform, sandboxes } = await commandOnPage();
            sandboxes.value = [...sandboxes.value, sandboxSummary({ id: `new`, name: `workspace-2`, token: `tok`, setupCodeClaimedAt: new Date().toISOString() })];
            await advanceTimersByTimeAsync(3_000);
            expect(add.claimedAt.value).toEqual(expect.any(String));

            await advanceTimersByTimeAsync(TTL + 60_000);

            expect(platform.setupCode).toHaveBeenCalledTimes(1);
            expect(add.minted.value?.code).toBe(`code-new`);
            expect(add.command.step.selectedCommand.value).toMatch(FIRST_CODE);
        } finally {
            jest.useRealTimers();
        }
    });

    it(`takes the command off the page and offers a new code when the fresh one cannot be minted`, async () => {
        jest.useFakeTimers();
        try {
            const { add, platform } = await commandOnPage();
            platform.setupCode.mockRejectedValueOnce(new Error(`platform down`));

            await advanceTimersByTimeAsync(TTL + 60_000);

            expect(add.command.step.selectedCommand.value).toBe(``);
            expect(add.renewal.renewError.value).toMatchObject({ tone: `warning` });
            await add.renewal.renew();
            expect(add.command.step.selectedCommand.value).toContain(`code-new-2`);
            expect(add.renewal.renewError.value).toBeNull();
        } finally {
            jest.useRealTimers();
        }
    });
});

describe(`an address already answering`, () => {
    it(`probes it first and makes the row only once the sandbox there let this account in, then lists it here once`, async () => {
        const { add, create, attach, enter, listHere } = stage();
        await add.read();
        add.name.value = `lab`;
        add.pick.value = ATTACH;
        add.attach.domain.value = `lab.example.com`;
        await add.create();
        expect({
            made: create.mock.calls.map(([name]) => name),
            recorded: attach.mock.calls.map(([id, url]) => [id, url]),
            started: add.started.value?.kind,
            entered: enter.mock.calls.length,
            listed: listHere.mock.calls,
        }).toEqual({ made: [`lab`], recorded: [[`new`, `https://lab.example.com`]], started: `attach`, entered: 1, listed: [[`new`]] });
    });

    it(`makes nothing for one that does not answer, and says so`, async () => {
        const { add, create, listHere } = stage({ probe: { kind: `unreachable` } });
        await add.read();
        add.pick.value = ATTACH;
        add.attach.domain.value = `nowhere.example.com`;
        await add.create();
        expect({ made: create.mock.calls.length, started: add.started.value, outcome: add.attach.outcome.value?.kind, listed: listHere.mock.calls.length }).toEqual({
            made: 0,
            started: undefined,
            outcome: `unreachable`,
            listed: 0,
        });
    });

    it(`cannot be pressed without an address`, async () => {
        const { add } = stage();
        await add.read();
        add.pick.value = ATTACH;
        expect(add.blocked.value).toBe(true);
    });
});

describe(`finishing a setup left unfinished, anywhere`, () => {
    const unfinished = sandboxSummary({ id: `old`, name: `targowisko`, token: `tok`, lastSeenAt: null });

    it(`shows its command again in a browser`, async () => {
        const { add, openDesktopLink } = stage({ rows: [unfinished] });
        await add.resume(unfinished);
        expect({ started: add.started.value?.kind, handed: openDesktopLink.mock.calls.length, created: add.created.value?.id }).toEqual({
            started: `command`,
            handed: 0,
            created: `old`,
        });
    });

    it(`waits on the machine of ours already on its row, starting no other`, async () => {
        const hostedRow = sandboxSummary({ id: `old`, name: `targowisko`, token: `tok`, lastSeenAt: null, hosted: { region: `iad`, warm: true } });
        const { add, hostedProvision } = stage({ rows: [hostedRow] });
        await add.resume(hostedRow);
        expect({ started: add.started.value?.kind, provisioned: hostedProvision.mock.calls.length }).toEqual({ started: `hosted`, provisioned: 0 });
    });

    it(`starts a machine of ours on it where the address asked for one`, async () => {
        const { add, hostedProvision } = stage({ inApp: true, rows: [unfinished] });
        await add.resume(unfinished, `hosted`);
        expect({ started: add.started.value?.kind, provisioned: hostedProvision.mock.calls.map(([id]) => id) }).toEqual({
            started: `hosted`,
            provisioned: [`old`],
        });
    });
});

// The dialog closed while Create was in the air and opened again (a fresh form), or Create pressed in another window:
// the press still in the air is the account's, and a second one is turned away rather than making a second sandbox.
describe(`one press at a time`, () => {
    it(`turns a second Create away while the first is still making its sandbox`, async () => {
        let answer: () => void = () => undefined;
        const held = new Promise<void>((resolve) => {
            answer = resolve;
        });
        const first = stage({ createHeld: held });
        await first.add.read();
        const pressed = first.add.create();
        expect(first.add.busy.value).toBe(true);

        const again = stage();
        await again.add.read();
        expect(again.add.busy.value).toBe(true);
        await again.add.create();
        expect(again.create).not.toHaveBeenCalled();

        answer();
        await pressed;
        expect({ made: first.create.mock.calls.length, busy: again.add.busy.value }).toEqual({ made: 1, busy: false });
    });
});
