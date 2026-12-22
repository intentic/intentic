// A MOVE OF THE SANDBOX THIS PAGE RUNS IN, PAST ITS HANDOVER: the one run that pressed it goes on through the silence and
// the return, and says where the sandbox runs by what the devices list. What is pinned here is what the page decides once
// it answers, and that a page reloaded mid-move goes on from there.
import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { SandboxMoveLine } from "@intentic/sandbox-contract/schemas/device-move";
import { nextTick } from "vue";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import * as actualSandboxRpc from "../../../client/sandbox/sandboxRpc";
import { signalConnection } from "../../../client/sandbox/useSandbox";
import { queryClient } from "../../../lib/queryPersistence";
import { MOVE_STARTED } from "../../../models/sandbox/devices/placement/moveSteps";
import { restartExpected } from "../../../models/sandbox/live/sandboxRestart";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { forgetReturns } from "../../../workbench/operations/followReturn";
import { forgetOperations, operationAt, useOperations } from "../../../workbench/operations/operations";
import type { MoveOutcome, MoveRunProgress } from "./useSandboxMove";
import type { NoticeModel } from "@intentic/ui";

// Which boot answers; undefined, a daemon older than `running`.
let boot: number | undefined = 1;
type Info = Awaited<ReturnType<actualSandboxRpc.SandboxRpc[`system`][`info`]>>;
const info = async (): Promise<Info> => ({ version: `1.0.0`, ...(boot === undefined ? {} : { running: { bootedAt: boot, build: { base: `intentic-sandbox:dev` } } }) }) as Info;
// The sandbox on screen's daemon.
const realSandboxRpc = { ...actualSandboxRpc };
// allow(editor-module-mock): the move is followed through the plain client of the sandbox on screen; only its daemon stands in.
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ system: { info } }) }));
const { followMove, resumeMove, startMoveRun, useHandover } = await import("./useSandboxMove");
// The window's connection to the sandbox on screen, up or lost.
const reach = (up: boolean): void => signalConnection(up ? { kind: `frame`, at: Date.now() } : { kind: `disconnect` });

const PC = { key: `ada-pc`, hostId: `ada-pc`, name: `ada-pc` };
const BOX = { key: `build-box`, hostId: `build-box`, name: `build-box` };
const ASK = { slug: `fable`, name: `Fable`, running: true, from: PC, to: BOX };

// What a page before this one kept of a move it was following, beside its restart.
const KEPT_AT = Date.now() - 60_000;
const KEPT_KEY = `intentic.restart.sbx_kept.devices/moves/fable`;
const KEPT = {
    sandbox: `sbx_kept`,
    id: `devices/moves/fable`,
    what: `Moving Fable from ada-pc to build-box`,
    quiet: { title: `Moving to build-box`, detail: `It reconnects by itself.` },
    startedAt: KEPT_AT,
    follow: {
        slug: `fable`,
        name: `Fable`,
        from: { key: `ada-pc`, name: `ada-pc` },
        to: { key: `build-box`, name: `build-box` },
        expectedMs: 20_000,
        quietAt: KEPT_AT + 1_000,
        at: { phase: `away`, work: `over`, wentDown: true, startedAt: KEPT_AT, since: KEPT_AT + 1_000 },
    },
};

// Which computer lists the sandbox running; undefined while no list says.
let on: string | undefined;
const devices = () => ({
    devices: [PC, BOX].map(({ key }) => ({ key, label: key, sandboxes: key === on ? [{ slug: `fable`, running: true }] : [] })),
});

const settle = (): Promise<void> => advanceTimersByTimeAsync(0);
const connection = async (up: boolean): Promise<void> => {
    reach(up);
    await nextTick();
    await settle();
};

/** Presses the move and hands it over: its stream ends with neither a result nor an error, as the daemon stops. */
const handOver = async (last: SandboxMoveLine[] = [], offlineMs = 20_000): Promise<void> => {
    async function* lines(): AsyncGenerator<SandboxMoveLine> {
        yield { kind: `progress`, step: `handover` } as SandboxMoveLine;
        yield* last;
    }
    startMoveRun(useOperations<MoveOutcome, NoticeModel, MoveRunProgress>(`devices/moves`), ASK, (report) =>
        followMove(ASK, { self: true, bytes: 1, offlineMs }, async () => lines(), report),
    );
    await settle();
};
const move = () => operationAt<MoveOutcome, NoticeModel, MoveRunProgress>(`devices/moves/fable`);

beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    activeSandboxId.value = `sbx_1`;
    reach(true);
    boot = 1;
    on = PC.key;
    jest.spyOn(queryClient, `fetchQuery`).mockImplementation(async () => devices());
});

afterEach(() => {
    forgetReturns();
    forgetOperations();
    jest.restoreAllMocks();
    jest.useRealTimers();
    localStorage.clear();
    activeSandboxId.value = undefined;
});

it(`goes on after a reload from where the page before this one was`, async () => {
    activeSandboxId.value = `sbx_kept`;
    localStorage.setItem(KEPT_KEY, JSON.stringify(KEPT));
    reach(false);
    resumeMove();
    await settle();
    expect(useHandover().value).toMatchObject({ quietAt: KEPT_AT + 1_000, at: { phase: `away`, since: KEPT_AT + 1_000 } });
    on = BOX.key;
    await connection(true);
    expect(move()).toMatchObject({ state: `done`, value: { kind: `moved`, on: `build-box` } });
    expect(localStorage.getItem(KEPT_KEY)).toBeNull();
});

it(`is drawn from the handover through the silence, and landed once the new computer lists it`, async () => {
    await handOver();
    const shown = useHandover();
    expect(shown.value).toMatchObject({ name: `Fable`, to: { name: `build-box` }, at: { phase: `leaving` } });
    // Every surface that reads a silence reads this one as the move.
    expect(restartExpected(`sbx_1`)?.quiet.title).toContain(`build-box`);

    await connection(false);
    expect(shown.value?.at.phase).toBe(`away`);
    on = BOX.key;
    await connection(true);
    expect(move()).toMatchObject({ state: `done`, value: { kind: `moved`, on: `build-box` } });
    expect(shown.value).toBeUndefined();
    expect(restartExpected(`sbx_1`)).toBeUndefined();
});

it(`says a move that failed after the handover left it back on the old computer`, async () => {
    await handOver();
    await connection(false);
    await connection(true);
    expect(move()?.failure).toMatchObject({ title: `Fable is back on ada-pc`, detail: `The move to build-box didn't finish.` });
});

it(`takes a refusal said before the stop as the move's own failure, in its words`, async () => {
    await handOver([{ kind: `error`, message: `build-box refused the copy: disk full.` }]);
    expect(move()?.failure?.detail).toBe(`build-box refused the copy: disk full.`);
    expect(useHandover().value).toBeUndefined();
});

// A gap shorter than the connection's own check is never heard as a silence at all.
it(`takes a new boot answering as the return, where no silence was heard`, async () => {
    await handOver();
    await advanceTimersByTimeAsync(20_000);
    expect(move()?.state).toBe(`running`);
    boot = 2;
    on = BOX.key;
    await advanceTimersByTimeAsync(10_000);
    expect(move()?.value).toMatchObject({ kind: `moved`, on: `build-box` });
});

it(`waits on the old computer still listing it where no boot can be compared`, async () => {
    boot = undefined;
    await handOver();
    await advanceTimersByTimeAsync(60_000);
    // It may only not have stopped yet.
    expect(useHandover().value?.at.phase).toBe(`leaving`);
    on = BOX.key;
    await advanceTimersByTimeAsync(5_000);
    expect(move()?.state).toBe(`done`);
});

it(`gives the silence back to the outage reading past the move's patience, and takes a return nobody lists as landed`, async () => {
    await handOver();
    await connection(false);
    await advanceTimersByTimeAsync(5 * 60_000);
    expect(move()?.value).toMatchObject({ kind: `overdue` });
    expect(useHandover().value).toBeUndefined();
    expect(restartExpected(`sbx_1`)).toBeUndefined();

    forgetOperations();
    await connection(true);
    await handOver();
    on = undefined;
    await connection(false);
    await connection(true);
    await advanceTimersByTimeAsync(30_000);
    expect(move()?.value).toMatchObject({ kind: `moved`, on: `build-box` });
});

it(`goes on from the move an editor before the ledger kept, in its own key`, async () => {
    const startedAt = Date.now() - 60_000;
    const progress = { ...MOVE_STARTED, handover: true };
    localStorage.setItem(
        `intentic.move.handover`,
        JSON.stringify({ sandbox: `sbx_1`, slug: `fable`, name: `Fable`, from: PC, to: BOX, progress, bytes: 1, expectedMs: 20_000, startedAt, phase: `away`, quietAt: startedAt + 1_000 }),
    );
    reach(false);
    resumeMove();
    await settle();
    expect(localStorage.getItem(`intentic.move.handover`)).toBeNull();
    expect(useHandover().value).toMatchObject({ quietAt: startedAt + 1_000, at: { phase: `away`, startedAt } });
    on = BOX.key;
    await connection(true);
    expect(move()?.value).toMatchObject({ kind: `moved`, on: `build-box` });
});

it(`keeps what a reload goes on from beside its restart, and starts nothing where there is none`, async () => {
    resumeMove();
    expect(move()).toBeUndefined();
    await handOver();
    await connection(false);
    const kept = JSON.parse(localStorage.getItem(`intentic.restart.sbx_1.devices/moves/fable`) ?? `null`);
    expect(kept.follow).toMatchObject({ slug: `fable`, at: { phase: `away` } });
    // Anything else in that key is dropped rather than drawn.
    localStorage.setItem(`intentic.move.handover`, `{"sandbox":"sbx_1"}`);
    forgetOperations();
    resumeMove();
    expect(move()).toBeUndefined();
    expect(localStorage.getItem(`intentic.move.handover`)).toBeNull();
});
