import { resetSandboxScope } from "@intentic/extension-api";
import type { SandboxSummary } from "@intentic/api-contract";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import { ORPCError } from "@orpc/client";
import { stubGlobal, mocked, waitFor } from "@intentic/testing/bun";
import { nextTick } from "vue";

stubGlobal(`localStorage`, { getItem: () => null, setItem: () => {}, removeItem: () => {} });
jest.doMock("../../../lib/useApi", () => ({
    apiClient: {
        sandbox: { list: jest.fn(), delete: jest.fn(), leave: jest.fn(), hostedProvision: jest.fn(), hostedRelease: jest.fn(), wake: jest.fn() },
    },
}));
// The desktop app as the page sees it (`__INTENTIC_DESKTOP__`), and the links handed to it.
let desktop: { sandboxWakes?: boolean } | undefined;
const handed: string[] = [];
const desktopModule = { ...(await import("../../../app/environments/desktop")) };
jest.doMock("../../../app/environments/desktop", () => ({
    ...desktopModule,
    desktopApp: () => desktop,
    openDesktopLink: (link: string) => handed.push(link),
}));
// The leave action, which a member's removal goes through (loaded when one happens): its own suite pins what it does.
const leaveSandbox = jest.fn();
jest.doMock("../leaveSandbox", () => ({ leaveSandbox: (...args: unknown[]) => leaveSandbox(...args) }));
// What this person's account says of them, which nothing here has been told unless a test holds it back.
let accountSays: Promise<void> = Promise.resolve();
const preferencesModule = { ...(await import("../../../app/accountPreferences")) };
jest.doMock("../../../app/accountPreferences", () => ({ ...preferencesModule, accountPreferencesWorn: () => accountSays }));
const { apiClient } = await import("../../../lib/useApi");
const listMock = mocked(apiClient.sandbox.list);
const { queryClient } = await import("../../../lib/queryPersistence");
const { setDaemonBoot } = await import("../useDaemonBoot");
const { signalConnection, useSandbox } = await import("../useSandbox");
const { rememberListed, rememberedAccount } = await import("../../directory/deviceDirectory");
const { activeSandboxId } = await import("../../../app/storage/activeSandbox");
const { recentSandboxes } = await import("../recentSandboxes");
const { sleeperWakingFor, wakePendingFor } = await import("../wake/wakeWindow");

const summary = (id: string): SandboxSummary => sandboxSummary({ id });

// Sandbox list lives in the shared query cache; clear it each test so it starts empty. refresh() forces a
// fetch past staleTime to keep the mocks deterministic.
beforeEach(() => {
    queryClient.clear();
    jest.resetAllMocks();
    accountSays = Promise.resolve();
});

describe(`sandbox list cache retention`, () => {
    it(`keeps a list written before any fetch past the default gc window`, () => {
        jest.useFakeTimers();
        try {
            const sandbox = useSandbox();
            // As a window opened from this device's memory seeds it (recovery/directMode.ts): a write, and no fetch to
            // carry the list's own gcTime. Evicted, the open sandbox read as gone (its logo the bare server glyph) and the
            // next navigation sent the reader to Home, told it was not on their account.
            queryClient.setQueryData([`sandbox`, `list`], [summary(`a`)]);
            jest.advanceTimersByTime(60 * 60_000);
            expect(sandbox.sandboxes.value.map((row) => row.id)).toEqual([`a`]);
            expect(sandbox.listAnswered.value).toBe(true);
        } finally {
            jest.useRealTimers();
        }
    });
});

describe(`useSandbox list/mutation race`, () => {
    it(`cannot restore a hosted machine from a provision response returned after release`, async () => {
        const sandbox = useSandbox();
        const row = summary(`a`);
        listMock.mockResolvedValue({ sandboxes: [row] });
        await sandbox.refresh();
        const provision = Promise.withResolvers<SandboxSummary>();
        mocked(apiClient.sandbox.hostedProvision).mockReturnValue(provision.promise);
        const provisioning = sandbox.hostedProvision(row.id, row.token!);
        const local = { ...row, token: `local-token` };
        mocked(apiClient.sandbox.hostedRelease).mockResolvedValue(local);
        await sandbox.hostedRelease(row.id);
        provision.resolve({ ...row, hosted: { region: `iad`, warm: true } });
        await provisioning;
        expect(sandbox.sandboxes.value).toEqual([local]);
        expect(apiClient.sandbox.hostedProvision).toHaveBeenCalledTimes(1);
        expect(apiClient.sandbox.hostedProvision).toHaveBeenCalledWith({ sandboxId: row.id, token: row.token });
    });

    it(`shares a pending cancellation instead of rotating the local identity twice`, async () => {
        const sandbox = useSandbox();
        const release = Promise.withResolvers<SandboxSummary>();
        mocked(apiClient.sandbox.hostedRelease).mockReturnValue(release.promise);
        const first = sandbox.hostedRelease(`a`);
        const second = sandbox.hostedRelease(`a`);
        expect(apiClient.sandbox.hostedRelease).toHaveBeenCalledTimes(1);
        expect(apiClient.sandbox.hostedRelease).toHaveBeenCalledWith({ sandboxId: `a` });
        const local = summary(`a`);
        release.resolve(local);
        expect(await Promise.all([first, second])).toEqual([local, local]);
    });
    it(`cancels an in-flight list() so its pre-delete response can't resurrect a removed sandbox`, async () => {
        const sandbox = useSandbox();
        const a = summary(`a`);
        const b = summary(`b`);
        listMock.mockResolvedValue({ sandboxes: [a, b] });
        await sandbox.refresh();
        expect(sandbox.sandboxes.value).toEqual([a, b]);

        // Hold a background refresh() open while `b` still exists, to simulate a stale in-flight read.
        let resolveStale: (value: { sandboxes: SandboxSummary[] }) => void;
        listMock.mockImplementation(() => new Promise((resolve) => (resolveStale = resolve)));
        const stale = sandbox.refresh();
        // Let the user's removal complete fully before the stale read lands.
        mocked(apiClient.sandbox.delete).mockResolvedValue({ ok: true });
        await sandbox.remove(b.id);
        expect(sandbox.sandboxes.value).toEqual([a]);
        // cancelQueries drops the stale fetch, so its late response is ignored and `b` never comes back.
        resolveStale!({ sandboxes: [a, b] });
        await stale;
        expect(sandbox.sandboxes.value).toEqual([a]);
    });

    // Removed on purpose, so a later list that lacks it is no reason to offer it back (recovery/deviceDirectory.ts).
    it(`forgets a sandbox this device remembers once its removal lands`, async () => {
        const owner = { id: `u1`, email: `owner@example.com`, name: `Owner`, image: null };
        const a = { ...summary(`a`), daemonUrl: `https://sandbox-82789f4106b4.sbx.intentic.dev` };
        const b = { ...summary(`b`), daemonUrl: `https://sandbox-574ea8038415.sbx.intentic.dev` };
        rememberListed(owner, [a, b], `id-1`);
        listMock.mockResolvedValue({ sandboxes: [a, b] });
        const sandbox = useSandbox();
        await sandbox.refresh();
        mocked(apiClient.sandbox.delete).mockResolvedValue({ ok: true });
        await sandbox.remove(b.id);
        expect(rememberedAccount(`owner@example.com`)?.sandboxes.map((entry) => entry.id)).toEqual([`a`]);
    });

    it(`keeps a removing row gone even when a mid-flight list() reads pre-delete server truth`, async () => {
        const sandbox = useSandbox();
        const a = summary(`a`);
        const b = summary(`b`);
        listMock.mockResolvedValue({ sandboxes: [a, b] });
        await sandbox.refresh();

        // Hold delete open (slow teardown) so `b` stays in `removing`.
        let resolveDelete: (value: { ok: boolean }) => void;
        mocked(apiClient.sandbox.delete).mockImplementation(() => new Promise((resolve) => (resolveDelete = resolve)));
        const removal = sandbox.remove(b.id);
        expect(sandbox.sandboxes.value).toEqual([a]);
        // Flush a macrotask so the held-open delete has actually started before driving the mid-flight read below.
        await new Promise((resolve) => setTimeout(resolve));

        // The queryFn's `removing` filter strips `b` from a pre-delete read, so it doesn't reappear.
        listMock.mockResolvedValue({ sandboxes: [a, b] });
        await sandbox.refresh();
        expect(sandbox.sandboxes.value).toEqual([a]);

        resolveDelete!({ ok: true });
        await removal;
        listMock.mockResolvedValue({ sandboxes: [a] });
        await sandbox.refresh();
        expect(sandbox.sandboxes.value).toEqual([a]);
    });
});

describe(`removing a sandbox from the account`, () => {
    it(`has a member leave through the leave action, and says how the sandbox's own side went`, async () => {
        const sandbox = useSandbox();
        const a = summary(`a`);
        const shared = { ...summary(`b`), tier: `collaborator` as const };
        listMock.mockResolvedValue({ sandboxes: [a, shared] });
        await sandbox.refresh();
        leaveSandbox.mockResolvedValue({ grant: `kept`, reason: `offline` });

        expect(await sandbox.remove(shared.id)).toEqual({ grant: `kept`, reason: `offline` });

        expect(leaveSandbox).toHaveBeenCalledWith(shared);
        expect(apiClient.sandbox.delete).not.toHaveBeenCalled();
        expect(sandbox.sandboxes.value).toEqual([a]);
    });

    it(`has an owner delete the row, with no leave to make`, async () => {
        const sandbox = useSandbox();
        const mine = summary(`a`);
        listMock.mockResolvedValue({ sandboxes: [mine] });
        await sandbox.refresh();
        mocked(apiClient.sandbox.delete).mockResolvedValue({ ok: true });

        expect(await sandbox.remove(mine.id)).toBeUndefined();

        expect(apiClient.sandbox.delete).toHaveBeenCalledWith({ sandboxId: mine.id });
        expect(leaveSandbox).not.toHaveBeenCalled();
    });

    it(`puts the row back when the leave fails, and passes the failure on`, async () => {
        const sandbox = useSandbox();
        const a = summary(`a`);
        const shared = { ...summary(`b`), tier: `viewer` as const };
        listMock.mockResolvedValue({ sandboxes: [a, shared] });
        await sandbox.refresh();
        leaveSandbox.mockRejectedValue(new Error(`platform refused`));

        await expect(sandbox.remove(shared.id)).rejects.toThrow(`platform refused`);

        expect(sandbox.sandboxes.value).toEqual([a, shared]);
    });
});

describe(`reachable`, () => {
    beforeEach(() => {
        signalConnection({ kind: `disconnect` });
        resetSandboxScope();
    });

    it(`goes true the moment the daemon's gate opens, with no reconnect`, () => {
        signalConnection({ kind: `frame`, at: 0 });
        setDaemonBoot({ ready: false, startedAt: 1_000, steps: [] });
        setDaemonBoot({ ready: true, startedAt: 1_000, steps: [] });
        expect(useSandbox().reachable.value).toBe(true);
    });

    it(`stays false for a ready daemon we have lost the stream to`, () => {
        // Readiness is the daemon's fact, liveness is ours: a dead stream still fails reachability.
        signalConnection({ kind: `frame`, at: 0 });
        setDaemonBoot({ ready: true, startedAt: 1_000, steps: [] });
        signalConnection({ kind: `failed`, failure: { kind: `network`, message: `gone` }, at: Date.now() });
        expect(useSandbox().reachable.value).toBe(false);
    });
});

// A sandbox found asleep is asked back from the platform; in the desktop app, one on its owner's own computer is then
// collected on this computer at once, rather than on the keeper's next poll there.
describe(`the wake a sleeping sandbox is asked back with`, () => {
    const asleep = async (row: SandboxSummary): Promise<void> => {
        // Torn down first, so the failure a previous case left cannot ask for this box's wake as the list selects it.
        signalConnection({ kind: `disconnect` });
        listMock.mockResolvedValue({ sandboxes: [row] });
        await useSandbox().refresh();
        activeSandboxId.value = row.id;
        signalConnection({ kind: `failed`, failure: { kind: `detached`, message: `no tunnel` }, at: Date.now() });
        // The watch runs, then the platform's answer.
        await new Promise((resolve) => setTimeout(resolve, 0));
        await new Promise((resolve) => setTimeout(resolve, 0));
    };

    beforeEach(() => {
        signalConnection({ kind: `disconnect` });
        handed.length = 0;
        desktop = { sandboxWakes: true };
        mocked(apiClient.sandbox.wake).mockResolvedValue({ ok: true });
    });
    afterEach(() => {
        desktop = undefined;
        activeSandboxId.value = undefined;
    });

    it(`has the desktop app collect it on this computer once the platform has it`, async () => {
        await asleep(summary(`own-1`));
        expect(apiClient.sandbox.wake).toHaveBeenCalledWith({ sandboxId: `own-1` });
        expect(handed).toEqual([`intentic://sandbox-wakes`]);
    });

    it(`leaves a hosted machine to the platform, which starts it itself`, async () => {
        await asleep({ ...summary(`hosted-1`), hosted: { region: `iad`, warm: true } });
        expect(apiClient.sandbox.wake).toHaveBeenCalledWith({ sandboxId: `hosted-1` });
        expect(handed).toEqual([]);
    });

    it(`hands nothing to an app that does not say it collects them, nor from a browser`, async () => {
        desktop = {};
        await asleep(summary(`own-2`));
        desktop = undefined;
        await asleep(summary(`own-3`));
        expect(handed).toEqual([]);
    });

    it(`retries a transient failed wake on a later connection attempt without waiting a minute`, async () => {
        const clock = jest.spyOn(Date, `now`).mockReturnValue(1_800_000_000_000);
        mocked(apiClient.sandbox.wake).mockRejectedValueOnce(new ORPCError(`BAD_GATEWAY`, { message: `temporarily unavailable` }));
        try {
            await asleep(summary(`wake-retry`));
            expect(apiClient.sandbox.wake).toHaveBeenCalledTimes(1);
            expect(handed).toEqual([]);
            clock.mockReturnValue(1_800_000_004_999);
            signalConnection({ kind: `failed`, failure: { kind: `detached`, message: `no tunnel` }, at: Date.now() });
            await nextTick();
            expect(apiClient.sandbox.wake).toHaveBeenCalledTimes(1);
            clock.mockReturnValue(1_800_000_005_000);
            signalConnection({ kind: `failed`, failure: { kind: `detached`, message: `no tunnel` }, at: Date.now() });
            await nextTick();
            await Promise.resolve();
            expect(apiClient.sandbox.wake).toHaveBeenCalledTimes(2);
            expect(handed).toEqual([`intentic://sandbox-wakes`]);
            expect(wakePendingFor(`wake-retry`, Date.now())).toBe(true);
            clock.mockReturnValue(1_800_000_010_000);
            signalConnection({ kind: `failed`, failure: { kind: `detached`, message: `no tunnel` }, at: Date.now() });
            await nextTick();
            expect(apiClient.sandbox.wake).toHaveBeenCalledTimes(2);
        } finally {
            clock.mockRestore();
        }
    });

    for (const code of [`PAYMENT_REQUIRED`, `FORBIDDEN`] as const) {
        it(`keeps the cooldown after a definitive ${code} wake refusal`, async () => {
            const clock = jest.spyOn(Date, `now`).mockReturnValue(1_800_000_000_000);
            mocked(apiClient.sandbox.wake).mockRejectedValue(new ORPCError(code, { message: `wake refused` }));
            try {
                await asleep(summary(`wake-${code}`));
                clock.mockReturnValue(1_800_000_005_000);
                signalConnection({ kind: `failed`, failure: { kind: `detached`, message: `no tunnel` }, at: Date.now() });
                await nextTick();
                expect(apiClient.sandbox.wake).toHaveBeenCalledTimes(1);
                expect(handed).toEqual([]);
                expect(wakePendingFor(`wake-${code}`, Date.now())).toBe(false);
            } finally {
                clock.mockRestore();
            }
        });
    }

    // One tab left open overnight on a sandbox out of hours asked 722 times in 16 hours, a minute apart (2026-11-27).
    it(`waits ten minutes after a definitive refusal before the next automatic ask, and less once the reader comes back`, async () => {
        const clock = jest.spyOn(Date, `now`).mockReturnValue(1_800_000_000_000);
        mocked(apiClient.sandbox.wake).mockRejectedValue(new ORPCError(`PAYMENT_REQUIRED`, { message: `out of hours` }));
        const dial = async (at: number): Promise<void> => {
            clock.mockReturnValue(at);
            signalConnection({ kind: `failed`, failure: { kind: `detached`, message: `no tunnel` }, at });
            await nextTick();
            await Promise.resolve();
        };
        try {
            await asleep(summary(`wake-hours`));
            expect(apiClient.sandbox.wake).toHaveBeenCalledTimes(1);
            await dial(1_800_000_000_000 + 5 * 60_000);
            expect(apiClient.sandbox.wake).toHaveBeenCalledTimes(1);
            await dial(1_800_000_000_000 + 10 * 60_000);
            expect(apiClient.sandbox.wake).toHaveBeenCalledTimes(2);
            // A minute later the reader is back from the plan's checkout tab: the next failed dial asks at once.
            document.dispatchEvent(new Event(`visibilitychange`));
            await dial(1_800_000_000_000 + 11 * 60_000);
            expect(apiClient.sandbox.wake).toHaveBeenCalledTimes(3);
        } finally {
            clock.mockRestore();
        }
    });

    it(`shares an in-flight wake between automatic recovery and a manual retry`, async () => {
        const answer = Promise.withResolvers<{ ok: boolean }>();
        mocked(apiClient.sandbox.wake).mockReturnValue(answer.promise);
        await asleep(summary(`wake-shared`));
        const retry = useSandbox().wake(`wake-shared`, `retry`);
        expect(apiClient.sandbox.wake).toHaveBeenCalledTimes(1);
        answer.resolve({ ok: true });
        await retry;
        expect(handed).toEqual([`intentic://sandbox-wakes`]);
    });

    // Every break asks, so the platform's word is what tells a sandbox that slept from one too busy to answer; a platform
    // from before it said leaves the list's word.
    it.each([
        [`the platform found it asleep`, { ok: true, asleep: true }, undefined, true],
        [`the platform found it up, whatever the list still says`, { ok: true, asleep: false }, { wakeable: true, heardAt: `2026-12-27T09:00:00.000Z` }, false],
        [`an older platform's list says it sleeps`, { ok: true }, { wakeable: true, heardAt: `2026-12-27T09:00:00.000Z` }, true],
        [`an older platform's list says nothing of sleep`, { ok: true }, null, false],
    ])(`is a wake only where it slept: %s`, async (name, answer, sleep, waking) => {
        mocked(apiClient.sandbox.wake).mockResolvedValue(answer);
        const id = `own-${name}`;
        await asleep({ ...summary(id), ...(sleep === undefined ? {} : { sleep }) });
        expect({ pending: wakePendingFor(id, Date.now()), waking: sleeperWakingFor(id, Date.now()) }).toEqual({ pending: true, waking });
    });

    it(`closes the window on the stream's first frame`, async () => {
        await asleep(summary(`own-7`));
        const before = wakePendingFor(`own-7`, Date.now());
        signalConnection({ kind: `frame`, at: Date.now() });
        expect({ before, after: wakePendingFor(`own-7`, Date.now()) }).toEqual({ before: true, after: false });
    });

    it(`closes the window when the active sandbox changes away`, async () => {
        await asleep(summary(`own-8`));
        const before = wakePendingFor(`own-8`, Date.now());
        activeSandboxId.value = `elsewhere`;
        await nextTick();
        expect({ before, after: wakePendingFor(`own-8`, Date.now()) }).toEqual({ before: true, after: false });
    });

    it(`opens none for a sandbox the loop is not dialling, nor for one that answered while the ask was out`, async () => {
        const background = summary(`own-10`);
        listMock.mockResolvedValue({ sandboxes: [background, summary(`own-11`)] });
        await useSandbox().refresh();
        activeSandboxId.value = `own-11`;
        await useSandbox().wake(background.id, `retry`);
        expect({ asked: mocked(apiClient.sandbox.wake).mock.calls, pending: wakePendingFor(background.id, Date.now()) }).toEqual({
            asked: [[{ sandboxId: background.id }]],
            pending: false,
        });

        signalConnection({ kind: `disconnect` });
        const answer = Promise.withResolvers<{ ok: boolean }>();
        mocked(apiClient.sandbox.wake).mockReturnValue(answer.promise);
        const asking = useSandbox().wake(`own-11`, `retry`);
        signalConnection({ kind: `frame`, at: Date.now() });
        answer.resolve({ ok: true });
        await asking;
        expect(wakePendingFor(`own-11`, Date.now())).toBe(false);
    });
});

it(`selecting a sleeping hosted sandbox asks the platform to wake it before a failed daemon read`, async () => {
    const row = { ...summary(`sleeping-selection`), hosted: { region: `iad`, warm: true, state: `asleep` as const } };
    listMock.mockResolvedValue({ sandboxes: [row] });
    mocked(apiClient.sandbox.wake).mockResolvedValue({ ok: true });
    const sandbox = useSandbox();
    await sandbox.refresh();
    signalConnection({ kind: `disconnect` });
    sandbox.select(row.id);
    await Promise.resolve();
    expect(apiClient.sandbox.wake).toHaveBeenCalledWith({ sandboxId: row.id });
    // That ask opens the same waking window a failure's does, so a hosted wake gets the same fast last hop.
    await waitFor(() => expect(wakePendingFor(row.id, Date.now())).toBe(true));
});

// A browser the person signs in on for the first time, or again: nothing says which sandbox was open.
describe(`the sandbox a list opens where none is`, () => {
    const ran = (id: string): SandboxSummary => ({ ...summary(id), lastSeenAt: `2026-12-27T00:00:00.000Z` });

    beforeEach(() => {
        activeSandboxId.value = undefined;
        recentSandboxes.value = [];
    });

    it(`is the one the person used last, not their oldest`, async () => {
        listMock.mockResolvedValue({ sandboxes: [ran(`oldest`), ran(`work`)] });
        recentSandboxes.value = [`work`];
        await useSandbox().refresh();
        expect(activeSandboxId.value).toBe(`work`);
    });

    it(`is none of several nobody is known to have used, and stays the one picked then`, async () => {
        listMock.mockResolvedValue({ sandboxes: [ran(`oldest`), ran(`work`)] });
        const sandbox = useSandbox();
        await sandbox.refresh();
        expect(activeSandboxId.value).toBeUndefined();
        sandbox.select(`work`);
        await sandbox.refresh();
        expect(activeSandboxId.value).toBe(`work`);
        expect(recentSandboxes.value).toEqual([`work`]);
    });

    it(`is the only one there is, without asking the account`, async () => {
        accountSays = new Promise(() => {});
        listMock.mockResolvedValue({ sandboxes: [ran(`only`)] });
        await useSandbox().refresh();
        expect(activeSandboxId.value).toBe(`only`);
    });

    it(`waits for what the account says of it`, async () => {
        const said = Promise.withResolvers<void>();
        accountSays = said.promise;
        listMock.mockResolvedValue({ sandboxes: [ran(`oldest`), ran(`work`)] });
        const listed = useSandbox().refresh();
        await waitFor(() => expect(useSandbox().sandboxes.value).toHaveLength(2));
        recentSandboxes.value = [`work`];
        expect(activeSandboxId.value).toBeUndefined();
        said.resolve();
        await listed;
        expect(activeSandboxId.value).toBe(`work`);
    });

    it(`leaves the one an address named while the account was asked`, async () => {
        const said = Promise.withResolvers<void>();
        accountSays = said.promise;
        listMock.mockResolvedValue({ sandboxes: [ran(`oldest`), ran(`work`), ran(`linked`)] });
        recentSandboxes.value = [`work`];
        const listed = useSandbox().refresh();
        await waitFor(() => expect(useSandbox().sandboxes.value).toHaveLength(3));
        useSandbox().select(`linked`);
        said.resolve();
        await listed;
        expect(activeSandboxId.value).toBe(`linked`);
    });

    it(`is the one used before it once the open one is removed`, async () => {
        listMock.mockResolvedValue({ sandboxes: [ran(`oldest`), ran(`before`), ran(`open`)] });
        const sandbox = useSandbox();
        await sandbox.refresh();
        sandbox.select(`before`);
        sandbox.select(`open`);
        mocked(apiClient.sandbox.delete).mockResolvedValue({ ok: true });
        await sandbox.remove(`open`);
        expect(activeSandboxId.value).toBe(`before`);
    });
});
