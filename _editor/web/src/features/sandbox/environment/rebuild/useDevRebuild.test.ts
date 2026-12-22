import "@intentic/testing/dom";
import {
    DEV_REBUILD_ALIVE_MARK,
    DEV_REBUILD_CANCEL_MARK,
    DEV_REBUILD_EXIT_MARK,
    DEV_REBUILD_HOLD_MARK,
    DEV_REBUILD_QUIET_MARK,
    DEV_REBUILD_SWAP_MARK,
    DEV_REBUILD_TASKS_MARK,
    DEV_REBUILD_WAITING_MARK,
} from "@intentic/sandbox-contract/schemas/devices";
import { advanceTimersByTimeAsync, freshImport } from "@intentic/testing/bun";
import { effectScope } from "vue";
import { SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";

// A rebuild runs on another machine, detached, and ends by replacing the container this page is talking to. What is
// pinned here is that the run survives all of that: the component being thrown away, the daemon going quiet mid-build,
// and a reload afterwards — because none of those are the build stopping. A refusal is the real SandboxHttpError: an
// answer FROM the daemon, carrying the status the composable branches on.

const runDeviceCommand = jest.fn();
jest.doMock(`../../../../models/sandbox/devices/useDevices`, () => ({ runDeviceCommand }));

const { OUT_OF_CONTACT_MS, outOfContact, rebuildRunning, useDevRebuild: followRebuild } = await import("./useDevRebuild");
const { REBUILD_POLICY } = await import("./devRebuildLevers");
const { activeSandboxId } = await import("../../../../app/storage/activeSandbox");
const { forgetReturns } = await import("../../../../workbench/operations/followReturn");
const { restartFinished } = await import("../../../../workbench/operations/operationRestarts");
const { forgetOperations, operationAt } = await import("../../../../workbench/operations/operations");
const { useNotifications } = await import("../../../../workbench/notifications/notifications");
// The same module evaluated a second time: the page after a reload, its memory gone and this browser's storage intact.
// Imported here rather than inside the test that reloads, so the load is not charged to that test's clock.
const { pastRebuild } = await import("./rebuildHistory");
const { SETTLED_FRESH_MS } = await import("./rebuildRetirement");
const { receiveDesktopShown } = await import("../../../../workbench/window/onScreen");
const reloaded = await freshImport<typeof import("./useDevRebuild")>(`./useDevRebuild`, import.meta.url);

const HOST = `laptop`;
// The daemon hands back the command's stdout as `message`; `output` is the raw fenced answer, which must never be read
// as log text.
const log = (quiet: string, ...lines: readonly string[]): { ok: true; refused: false; message: string; output: string } => {
    const stdout = [`${DEV_REBUILD_QUIET_MARK} ${quiet}`, ...lines].join(`\n`);
    return { ok: true, refused: false, message: stdout, output: `Exit code 0 (success).\n--- stdout ---\n${stdout}` };
};
const started = { ok: true, refused: false, message: `The rebuild is running on that device.` };
// What a read rides when the daemon carrying it is the container being swapped: no answer at all.
const severed = new TypeError(`Failed to fetch`);
// A read the machine took and then killed at its deadline: `refused` false, because it is this attempt running out of
// time rather than the device turning the command away. The machine's own sentence, verbatim.
const killed = {
    ok: false,
    refused: false,
    message: `The command was killed after 60s. It either takes longer than that, or it is waiting for input that nobody can type: there is no terminal on this end.`,
};

const SANDBOX = `sbx-1`;
const keptKey = (slug: string): string => `intentic.restart.${SANDBOX}.sandbox/${slug}/checkout-rebuild`;
/** What this browser keeps of the rebuild for a reload to go on from. */
const kept = (slug: string): unknown => JSON.parse(localStorage.getItem(keptKey(slug)) ?? `{}`).follow;
const keep = (slug: string, follow: object): void => {
    const quiet = { title: `Restarting onto the image you built`, detail: `It reconnects by itself.` };
    localStorage.setItem(keptKey(slug), JSON.stringify({ sandbox: SANDBOX, id: `sandbox/${slug}/checkout-rebuild`, what: `Rebuilding`, quiet, startedAt: Date.now(), follow }));
};
// The page going: what it was following and what it knew of its runs, with this browser's storage left as it was.
const reload = (): void => {
    const stored = Object.entries(localStorage);
    forgetReturns();
    forgetOperations();
    for (const [key, value] of stored) {
        localStorage.setItem(key, String(value));
    }
};

// Each test takes a slug of its own: the run is module state on purpose, so it outlives everything a test could unmount.
let counter = 0;
const nextSlug = (): string => `box-${(counter += 1)}`;

// Every follower inside the test's own scope, as a mounted card's is: the clock it draws with is the window's one shared
// clock, which a follower left behind would keep running on the timers of a test long over.
let scope = effectScope();
const inScope = <T>(make: () => T): T => {
    const made = scope.run(make);
    if (made === undefined) {
        throw new Error(`the test's scope has already been stopped`);
    }
    return made;
};
const useDevRebuild = (slug: string): ReturnType<typeof followRebuild> => inScope(() => followRebuild(slug));

// One poll interval, with every promise it settles.
const POLL_MS = 4_000;
const nextPoll = async (times = 1): Promise<void> => {
    for (let index = 0; index < times; index += 1) {
        await advanceTimersByTimeAsync(POLL_MS);
    }
};

beforeEach(() => {
    activeSandboxId.value = SANDBOX;
    scope = effectScope();
    jest.useFakeTimers();
    // The hub row's ledger outlives every test (module state), and while it holds a run (one an earlier test left
    // building) it keeps the window's one seconds clock armed on that test's fake timers. A focus re-arms every clock in
    // use on this test's, as it does for a window coming back.
    window.dispatchEvent(new Event(`focus`));
    runDeviceCommand.mockReset();
    // A lever an earlier test pulled with nobody watching left its receipt; each test reads its own.
    while (useNotifications().receipt.value !== undefined) {
        useNotifications().dismissReceipt();
    }
    localStorage.clear();
});

afterEach(() => {
    scope.stop();
    forgetReturns();
    forgetOperations();
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
});

it(`follows the machine's log from the moment the build is under way`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`3`, `#8 [builder 2/9] RUN pnpm install`));
    const { run } = useDevRebuild(slug);

    await useDevRebuild(slug).start(HOST);
    expect(run.phase).toBe(`building`);
    expect(runDeviceCommand).toHaveBeenNthCalledWith(1, HOST, `dev-rebuild`);

    await nextPoll(0);
    await advanceTimersByTimeAsync(0);
    expect(runDeviceCommand).toHaveBeenNthCalledWith(2, HOST, `dev-rebuild-log`);
    expect(run.lines).toEqual([`#8 [builder 2/9] RUN pnpm install`]);
    expect(run.quietFor).toBe(3);
});

it(`counts the wait in seconds while the build runs, and stops the clock when it ends`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `working`));
    const { run, elapsed } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);

    await nextPoll(15);
    // One tick past the last poll window: a timer due exactly at a window's edge is left for the next advance.
    await advanceTimersByTimeAsync(1_000);
    expect(elapsed.value).toBeGreaterThanOrEqual(60);

    runDeviceCommand.mockResolvedValue(log(`0`, `done`, `${DEV_REBUILD_EXIT_MARK} 0`));
    await nextPoll(1);
    expect(run.phase).toBe(`done`);
    const settled = elapsed.value;
    await advanceTimersByTimeAsync(30_000);
    expect(elapsed.value).toBe(settled);
});

// The build's last act is swapping this container, so the daemon carrying these polls dies underneath them. That is the
// swap, not a failure, and the run has to say so rather than going blank.
it(`reads the daemon going quiet mid-build as the restart, then picks the log back up`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`2`, `#14 exporting layers`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockRejectedValue(new TypeError(`Failed to fetch`));
    await nextPoll(1);
    expect(run.phase).toBe(`restarting`);
    // The lines the build did print are kept: a restart is not a reason to forget what it said.
    expect(run.lines).toEqual([`#14 exporting layers`]);

    runDeviceCommand.mockResolvedValue(log(`1`, `#14 exporting layers`, `${DEV_REBUILD_EXIT_MARK} 0`));
    await nextPoll(1);
    expect(run.phase).toBe(`done`);
    expect(run.exitCode).toBe(0);
});

// rog, 2026-10-15: the machine's network dropped in the middle of the image build, the sandbox went unreachable and
// was restarted for it, and the image's first download failed in the same outage. The card called that a failed
// restart. The log that lands after the silence names the step the build was really on.
it(`puts a run back on its image step when the log after a silence shows no swap, and fails it there`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#31 [runtime 12/80] RUN apt-get install`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);
    expect(run.stage).toBe(`image`);
    const imageAt = run.stageAt.image;

    runDeviceCommand.mockRejectedValue(severed);
    await nextPoll(2);
    expect(run.phase).toBe(`restarting`);
    expect(run.stage).toBe(`swap`);

    runDeviceCommand.mockResolvedValue(
        log(
            `0`,
            `#52 [runtime 49/80] RUN intentic scaffold monorepo --dir /opt --name starter`,
            `ERROR: failed to build: failed to solve`,
            `${DEV_REBUILD_EXIT_MARK} 1`,
        ),
    );
    await nextPoll(1);
    expect(run.phase).toBe(`failed`);
    expect(run.stage).toBe(`image`);
    expect(run.stageAt).toEqual({ compile: expect.any(Number), image: imageAt });
    expect(run.layers).toEqual({ done: 49, total: 80 });
    expect(run.fraction).toBeCloseTo(0.3 + (0.6 * 49) / 80);
    expect(run.swapAssumed).toBe(false);
    expect(kept(slug)).toBeUndefined();
});

// The same silence while the build goes on: the card goes back to following the image, and a swap the log does show
// later is taken as the swap.
it(`goes back to the image step when the build outlives a silence, and still reaches the real swap`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#31 [runtime 12/80] RUN apt-get install`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockRejectedValue(severed);
    await nextPoll(2);
    expect(run.stage).toBe(`swap`);
    // Kept across a reload as what it is, an assumption, so the reloaded page's first log can still undo it.
    expect(kept(slug)).toMatchObject({ restart: { assumed: true } });

    runDeviceCommand.mockResolvedValue(log(`2`, `#40 [runtime 30/80] RUN pnpm install`));
    await nextPoll(1);
    expect(run.phase).toBe(`building`);
    expect(run.stage).toBe(`image`);
    expect(run.layers).toEqual({ done: 30, total: 80 });

    runDeviceCommand.mockResolvedValue(
        log(`1`, `#90 naming to docker.io/library/intentic-sandbox:dev done`, `intentic: swapping the sandbox onto the new image`),
    );
    await nextPoll(1);
    runDeviceCommand.mockRejectedValue(severed);
    await nextPoll(1);
    expect(run.phase).toBe(`restarting`);
    expect(run.stage).toBe(`swap`);
    expect(run.swapAssumed).toBe(false);
});

// An answer FROM the daemon saying the device is away is not the swap: the container is plainly still here.
it(`does not call an answered error a restart`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`2`, `building`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    // 409: the daemon is right here and says the device is away. The device comes back; keep asking.
    runDeviceCommand.mockRejectedValue(new SandboxHttpError(409, `"laptop" could not be reached.`));
    await nextPoll(1);
    expect(run.phase).toBe(`building`);
    expect(run.trouble).toBe(`"laptop" could not be reached.`);
});

// A page newer than the container serving it — a dogfooding state — asking for a command this daemon's contract has
// never heard of. Four seconds later it will still not have heard of it.
it(`stops asking a daemon that does not know the command`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`2`, `building`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockRejectedValue(new SandboxHttpError(400, `This sandbox's daemon doesn't know that route.`));
    await nextPoll(1);
    expect(run.phase).toBe(`lost`);
    expect(run.trouble).toContain(`doesn't know that route`);

    const asked = runDeviceCommand.mock.calls.length;
    await nextPoll(3);
    expect(runDeviceCommand).toHaveBeenCalledTimes(asked);
});

it(`ends on the build's own exit status, and says which it was`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`0`, `ERROR: failed to solve`, `${DEV_REBUILD_EXIT_MARK} 1`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    expect(run.phase).toBe(`failed`);
    expect(run.exitCode).toBe(1);
    expect(rebuildRunning(run.phase)).toBe(false);
});

// The machine's own refusal — its "Run commands" switch off, no checkout recorded — is a value, not a wait.
it(`stops on the device's refusal and keeps its words`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValue({ ok: false, refused: true, message: `Refused: "Run commands" is switched off for this device.` });
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);

    expect(run.phase).toBe(`failed`);
    expect(run.trouble).toContain(`Run commands`);
    expect(runDeviceCommand).toHaveBeenCalledTimes(1);
});

// A MACHINE IS BUSIEST WHILE IT IS BUILDING, so the read that follows a build is the read most likely to be killed at
// its deadline — and the build it is reading about is detached out there, entirely unaffected by a poll that lost.
it(`treats a read the machine killed as a hiccup, not as a rebuild that failed`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`2`, `#8 [builder 2/9] RUN pnpm install`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockResolvedValue(killed);
    await nextPoll(1);
    expect(run.phase).toBe(`building`);
    expect(run.trouble).toContain(`killed after 60s`);
    // The lines the last good read brought are kept: a read that failed said nothing to replace them with.
    expect(run.lines).toEqual([`#8 [builder 2/9] RUN pnpm install`]);

    // And the follow is still going, so the build's own ending still arrives.
    runDeviceCommand.mockResolvedValue(log(`1`, `#14 exporting layers`, `${DEV_REBUILD_EXIT_MARK} 0`));
    await nextPoll(1);
    expect(run.phase).toBe(`done`);
    expect(run.exitCode).toBe(0);
    expect(run.trouble).toBeUndefined();
});

// Reads that never land leave `quietFor` frozen at whatever the last good one said, so the log's own silence can never
// end this follow. Going unheard-from is what does, on the same fifteen minutes a quiet log gets.
it(`gives up once the machine has gone unheard-from for as long as a quiet log would`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(killed);
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);

    await nextPoll(60);
    expect(run.phase).toBe(`building`);

    await nextPoll(180);
    expect(run.phase).toBe(`lost`);
    expect(run.trouble).toContain(`killed after 60s`);
    // Ended by silence, but long before the restart step: a machine too busy to answer, not a swap that never came back.
    expect(run.unheard).toBe(true);
    expect(outOfContact(run, Date.now())).toBe(false);
});

// Its "Run commands" switch went off mid-build, or the checkout moved out of that door's reach. The build is still out
// there; what ended is this browser's only window on it, which is what `lost` says and `failed` does not.
it(`calls a device that refuses the read lost, not a rebuild that failed`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`2`, `#3 [base 1/4]`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockResolvedValue({ ok: false, refused: true, message: `Refused: "Run commands" is switched off for this device.` });
    await nextPoll(1);
    expect(run.phase).toBe(`lost`);
    expect(run.trouble).toContain(`Run commands`);
    expect(run.exitCode).toBeUndefined();
});

// Switching views unmounts the card. The build does not care, and neither does the run.
it(`hands the same live run to a second reader of the same sandbox`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`5`, `#3 [base 1/4]`));
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    // A fresh call is what a remounted component does; it must not start a second build or forget the first.
    const { run, elapsed } = useDevRebuild(slug);
    expect(run.phase).toBe(`building`);
    expect(run.lines).toEqual([`#3 [base 1/4]`]);
    expect(elapsed.value).toBeGreaterThan(0);
    expect(runDeviceCommand).not.toHaveBeenCalledWith(HOST, `dev-rebuild`, expect.anything());
});

// A read still out when a new follow begins belongs to the follow it was asked for. Answered late, it must not start a
// second chain of polls beside the new one: CI saw this as a card polling twice every four seconds.
it(`keeps one chain of polls when a follow is replaced while its read is still out`, async () => {
    const slug = nextSlug();
    let answer: (value: unknown) => void = () => undefined;
    const late = new Promise((resolve) => {
        answer = resolve;
    });
    runDeviceCommand
        .mockResolvedValueOnce(started)
        .mockReturnValueOnce(late)
        .mockResolvedValueOnce(started)
        .mockResolvedValue(log(`2`, `#4 [builder 2/9]`));
    await useDevRebuild(slug).start(HOST);
    await useDevRebuild(slug).start(HOST);
    answer(log(`2`, `#3 [builder 1/9]`));
    await advanceTimersByTimeAsync(0);

    const asked = runDeviceCommand.mock.calls.length;
    await nextPoll(3);
    expect(runDeviceCommand).toHaveBeenCalledTimes(asked + 3);
    expect(useDevRebuild(slug).run.lines).toEqual([`#4 [builder 2/9]`]);
});

// The card probes for a terminal-run rebuild on mount; a reader who presses rebuild before that read answers owns the
// card, and the probe's answer about the moment before must not reset the run they started.
it(`lets a probe that answers after the reader started a rebuild leave that run alone`, async () => {
    const slug = nextSlug();
    let answer: (value: unknown) => void = () => undefined;
    const late = new Promise((resolve) => {
        answer = resolve;
    });
    runDeviceCommand.mockReturnValueOnce(late).mockResolvedValueOnce(started).mockResolvedValue(log(`2`, `#4 [builder 2/9]`));
    const { run, adopt, start } = useDevRebuild(slug);
    adopt(HOST);
    await start(HOST);
    const startedAt = run.startedAt;
    answer(log(`3`, `#1 an earlier build`));
    await advanceTimersByTimeAsync(0);

    expect(run.startedAt).toBe(startedAt);
    const asked = runDeviceCommand.mock.calls.length;
    await nextPoll(3);
    expect(runDeviceCommand).toHaveBeenCalledTimes(asked + 3);
});

// After the swap the page comes back on the new image with its memory wiped; the marker is what says a rebuild was
// being waited on, and the machine's log says how it went.
it.each([
    [`the run a reload left behind`, (slug: string) => keep(slug, { startedAt: Date.now() - 300_000 })],
    [`the marker an editor from before the ledger kept it left behind`, (slug: string) => localStorage.setItem(`intentic.devRebuild.${slug}`, String(Date.now() - 300_000))],
])(`resumes from %s, and reports the outcome`, async (_what, leave) => {
    const slug = nextSlug();
    leave(slug);
    // The sandbox answers before the machine holding the checkout is known, and answering ends no rebuild.
    restartFinished(SANDBOX);
    runDeviceCommand.mockResolvedValue(log(`4`, `#18 naming to intentic-sandbox:dev`, `${DEV_REBUILD_EXIT_MARK} 0`));

    const { run, elapsed } = useDevRebuild(slug);
    useDevRebuild(slug).adopt(HOST);
    await advanceTimersByTimeAsync(0);

    expect(run.phase).toBe(`done`);
    // Dated from the marker, so the reader is told how long the whole rebuild took, not how long since the reload.
    expect(elapsed.value).toBeGreaterThanOrEqual(300);
    expect(kept(slug)).toBeUndefined();
    expect(localStorage.getItem(`intentic.devRebuild.${slug}`)).toBeNull();
});

// A rebuild run from a terminal is the same rebuild; a log from last week is not news.
it(`adopts a rebuild nobody here started only while its log is still growing`, async () => {
    const fresh = nextSlug();
    runDeviceCommand.mockResolvedValue(log(`6`, `#5 [builder 1/9]`));
    const live = useDevRebuild(fresh);
    live.adopt(HOST);
    await advanceTimersByTimeAsync(0);
    expect(live.run.phase).toBe(`building`);

    const stale = nextSlug();
    runDeviceCommand.mockResolvedValue(log(`90000`, `an old build`));
    const quiet = useDevRebuild(stale);
    quiet.adopt(HOST);
    await advanceTimersByTimeAsync(0);
    expect(quiet.run.phase).toBe(`idle`);
    expect(quiet.run.lines).toEqual([]);
});

// THE CARD SHOWS WHAT THE GUARD REFUSES OVER. On rog, 2026-10-27, a build held at its swap gate for four hours was off
// the card (its log silent, as a held gate's is) while the guard refused every new rebuild over it: nothing to see,
// nothing to cancel. The machine now says whether the build's process is alive, and that is what decides.
it(`adopts a build whose process is alive however long its log has been silent, and not one whose process is gone`, async () => {
    const held = nextSlug();
    runDeviceCommand.mockResolvedValue(log(`14400`, `${DEV_REBUILD_ALIVE_MARK} 1`, `#27 DONE 223.2s`, DEV_REBUILD_WAITING_MARK));
    const parked = useDevRebuild(held);
    parked.adopt(HOST);
    await advanceTimersByTimeAsync(0);
    expect(parked.run).toMatchObject({ phase: `building`, waiting: true, quietFor: 0 });

    const hung = nextSlug();
    runDeviceCommand.mockResolvedValue(log(`90000`, `${DEV_REBUILD_ALIVE_MARK} 1`, `#12 [stage-0 4/23] RUN apt-get update`));
    const stuck = useDevRebuild(hung);
    stuck.adopt(HOST);
    await advanceTimersByTimeAsync(0);
    await nextPoll();
    // Still a build, since it still blocks the next one: the card keeps it, with its cancel, rather than calling it lost.
    expect(stuck.run.phase).toBe(`building`);

    const gone = nextSlug();
    runDeviceCommand.mockResolvedValue(log(`6`, `${DEV_REBUILD_ALIVE_MARK} 0`, `#5 [builder 1/9]`));
    const dead = useDevRebuild(gone);
    dead.adopt(HOST);
    await advanceTimersByTimeAsync(0);
    expect(dead.run.phase).toBe(`idle`);
});

// An older daemon cannot say whether the process is alive; a gate holding is still a build waiting on somebody.
it(`adopts a build held at its gate from a daemon that cannot say whether it is alive`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValue(log(`14400`, `#27 DONE 223.2s`, DEV_REBUILD_WAITING_MARK));
    const { run, adopt } = useDevRebuild(slug);
    adopt(HOST);
    await advanceTimersByTimeAsync(0);
    expect(run).toMatchObject({ phase: `building`, waiting: true });
});

// The guard turning a start away is the machine saying a rebuild is already going: that one is the answer.
it(`shows the rebuild already running when the guard turns a new one away`, async () => {
    const slug = nextSlug();
    runDeviceCommand
        .mockResolvedValueOnce({ ok: false, refused: false, message: `A rebuild of this sandbox is already running on that device.` })
        .mockResolvedValue(log(`14400`, `${DEV_REBUILD_ALIVE_MARK} 1`, `#27 DONE 223.2s`, DEV_REBUILD_WAITING_MARK));
    const { run, start } = useDevRebuild(slug);
    await start(HOST);
    expect(run).toMatchObject({ phase: `building`, waiting: true, trouble: undefined, startedAt: undefined });
    expect(runDeviceCommand).toHaveBeenNthCalledWith(2, HOST, `dev-rebuild-log`);
    expect(kept(slug)).toBeUndefined();
});

it(`keeps a start's failure when nothing is running there after all`, async () => {
    const slug = nextSlug();
    runDeviceCommand
        .mockResolvedValueOnce({ ok: false, refused: false, message: `cd: /gone: No such file or directory` })
        .mockResolvedValue(log(`3600`, `${DEV_REBUILD_ALIVE_MARK} 0`, `done`, `${DEV_REBUILD_EXIT_MARK} 0`));
    const { run, start } = useDevRebuild(slug);
    await start(HOST);
    expect(run).toMatchObject({ phase: `failed`, trouble: `cd: /gone: No such file or directory` });
});

it(`says nothing about a machine with no rebuild log at all`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValue(log(`-`));
    const { run } = useDevRebuild(slug);
    useDevRebuild(slug).adopt(HOST);
    await advanceTimersByTimeAsync(0);
    expect(run.phase).toBe(`idle`);
});

// A machine that sleeps mid-build never writes the exit mark, so the log simply stops. Waiting forever on it would be
// the same nothing the card showed before.
it(`gives up on a log that stopped growing and never said how it ended`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`16000`, `#9 [builder 5/9] RUN cargo build`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    expect(run.phase).toBe(`lost`);
    expect(run.lines).toEqual([`#9 [builder 5/9] RUN cargo build`]);
});

it(`keeps a settled run until it is dismissed, and refuses to dismiss a live one`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `still going`));
    const follower = useDevRebuild(slug);
    await follower.start(HOST);
    await nextPoll(1);

    follower.dismiss();
    expect(follower.run.phase).toBe(`building`);

    runDeviceCommand.mockResolvedValue(log(`0`, `built`, `${DEV_REBUILD_EXIT_MARK} 0`));
    await nextPoll(1);
    follower.dismiss();
    expect(follower.run.phase).toBe(`idle`);
    expect(follower.run.lines).toEqual([]);
});

// AN ENDING THAT ASKS NOTHING CLEARS ITSELF. The owner came back to the settings an hour after a rebuild and still had to
// press Dismiss before the card stopped drawing it. A success is news for minutes; a failure keeps its log and its fix.
it(`clears a finished rebuild by itself once it is ten minutes old, and not a moment before`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`0`, `built`, `${DEV_REBUILD_EXIT_MARK} 0`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);
    expect(run.phase).toBe(`done`);

    // Counted from the moment it ended, not from the read that happened to be the last one.
    await advanceTimersByTimeAsync(SETTLED_FRESH_MS - (Date.now() - (run.endedAt ?? 0)) - 1);
    expect(run.phase).toBe(`done`);
    await advanceTimersByTimeAsync(1);
    expect(run.phase).toBe(`idle`);
});

it(`keeps a failed rebuild until it is dismissed, however old it gets`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`0`, `error: boom`, `${DEV_REBUILD_EXIT_MARK} 1`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    await advanceTimersByTimeAsync(SETTLED_FRESH_MS * 6);
    expect(run.phase).toBe(`failed`);
});

it(`never clears a rebuild started after the one whose clock ran out`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValueOnce(log(`0`, `built`, `${DEV_REBUILD_EXIT_MARK} 0`));
    const follower = useDevRebuild(slug);
    await follower.start(HOST);
    await nextPoll(1);
    expect(follower.run.phase).toBe(`done`);

    await advanceTimersByTimeAsync(SETTLED_FRESH_MS / 2);
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`0`, `#9 [builder 5/9] RUN cargo build`));
    await follower.start(HOST);
    await advanceTimersByTimeAsync(SETTLED_FRESH_MS / 2 + POLL_MS);
    expect(follower.run.phase).toBe(`building`);
});

// THE RESTART STEP GONE SILENT. The swap takes down the daemon every read rides, so a silence there is the sandbox's own,
// and a healthy one is back inside half a minute. Past the patience the lane and the gate give a restart, the card stops
// promising a reconnect: on 2026-10-06 it kept promising for eighteen minutes over a daemon that crash-looped.
it(`calls the restart step out of contact at two minutes unheard, and not a millisecond before`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#18 exporting to image`));
    const { run } = useDevRebuild(slug);
    const begun = Date.now();
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockRejectedValue(severed);
    await nextPoll(1);
    expect(run.phase).toBe(`restarting`);
    expect(run.stage).toBe(`swap`);
    // The last read that landed is the one a poll before the daemon went.
    expect(run.heardAt).toBe(begun + POLL_MS);

    expect(OUT_OF_CONTACT_MS).toBe(120_000);
    expect(outOfContact(run, begun + POLL_MS + OUT_OF_CONTACT_MS - 1)).toBe(false);
    expect(outOfContact(run, begun + POLL_MS + OUT_OF_CONTACT_MS)).toBe(true);
});

// Before the swap a silence is a machine busy with the very build being read about, which says nothing about the build.
it(`never calls a build out of contact before its restart step, however long the machine has gone unheard`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`2`, `#12 [builder 4/9] RUN pnpm install`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockResolvedValue(killed);
    await nextPoll(150);
    expect(run.phase).toBe(`building`);
    expect(run.stage).toBe(`image`);
    expect(outOfContact(run, Date.now())).toBe(false);
});

// Out of contact ends the promise, not the follow: a slow first boot is still a boot, and the first read that lands is
// the card's way back.
it(`keeps asking once the restart is out of contact, and is back on the first read that lands`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#18 exporting to image`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockRejectedValue(severed);
    await nextPoll(40);
    expect(outOfContact(run, Date.now())).toBe(true);
    const asked = runDeviceCommand.mock.calls.length;
    await nextPoll(3);
    expect(runDeviceCommand).toHaveBeenCalledTimes(asked + 3);

    runDeviceCommand.mockResolvedValue(log(`3`, `#18 exporting to image`, `intentic: waiting for the new sandbox to answer`));
    await nextPoll(1);
    expect(run.phase).toBe(`building`);
    expect(run.heardAt).toBe(Date.now());
    expect(outOfContact(run, Date.now())).toBe(false);

    runDeviceCommand.mockResolvedValue(log(`1`, `intentic: the new sandbox is up`, `${DEV_REBUILD_EXIT_MARK} 0`));
    await nextPoll(1);
    expect(run.phase).toBe(`done`);
    expect(outOfContact(run, Date.now())).toBe(false);
});

// The silence ceiling still ends it, and the run it leaves remembers that it was the restart that went unheard.
it(`settles a restart that never answers as lost, and as out of contact`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#18 exporting to image`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockRejectedValue(severed);
    await nextPoll(225);
    expect(run.phase).toBe(`restarting`);
    await nextPoll(2);
    expect(run.phase).toBe(`lost`);
    expect(run.unheard).toBe(true);
    expect(outOfContact(run, Date.now())).toBe(true);
    expect(kept(slug)).toBeUndefined();
});

// A RELOAD IS NOT A NEW SILENCE. The tab that reloads mid-swap is the one most likely to, and before this it painted a
// fresh "Restarting onto it" and granted the swap another fifteen minutes each time.
it(`resumes a reload in the restart step on the silence it already had, not a fresh one`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `intentic: starting the new container`));
    const before = useDevRebuild(slug);
    await before.start(HOST);
    await nextPoll(1);
    runDeviceCommand.mockRejectedValue(severed);
    // Five minutes into a swap that never came back.
    await nextPoll(75);
    const { heardAt, stageAt } = before.run;

    reload();
    const after = inScope(() => reloaded.useDevRebuild(slug));
    expect(after.run.phase).toBe(`idle`);
    after.adopt(HOST);
    expect(after.run.stage).toBe(`swap`);
    expect(after.run.heardAt).toBe(heardAt);
    expect(after.run.stageAt).toEqual(stageAt);
    // Out of contact from the first paint, before any read has had the chance to fail again.
    expect(reloaded.outOfContact(after.run, Date.now())).toBe(true);

    // And the ceiling counts from that same silence: a poll or two past ten minutes on, where a fresh one would have
    // had fifteen.
    await nextPoll(148);
    expect(after.run.phase).toBe(`restarting`);
    await nextPoll(4);
    expect(after.run.phase).toBe(`lost`);
    expect(reloaded.outOfContact(after.run, Date.now())).toBe(true);
});

// The restart step a silence only assumed survives a reload as an assumption: the reloaded page's first log still
// takes the run back to its build.
it(`lets the first log after a reload undo a restart step it only assumed`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#31 [runtime 12/80] RUN apt-get install`));
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);
    runDeviceCommand.mockRejectedValue(severed);
    await nextPoll(5);

    reload();
    const after = inScope(() => reloaded.useDevRebuild(slug));
    after.adopt(HOST);
    expect(after.run.stage).toBe(`swap`);
    expect(after.run.swapAssumed).toBe(true);

    // adopt's own first read went out while the machine was still silent; the next one lands.
    runDeviceCommand.mockResolvedValue(log(`2`, `#40 [runtime 30/80] RUN pnpm install`));
    await nextPoll(2);
    expect(after.run.phase).toBe(`building`);
    expect(after.run.stage).toBe(`image`);
    expect(after.run.stageAt.swap).toBeUndefined();
});

// Before the restart step a tab closed mid-build says nothing about the build, so a reload there dates contact from the
// moment it starts asking again — as it always has.
it(`dates contact afresh for a reload that comes before the restart step`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`2`, `#12 [builder 4/9] RUN pnpm install`));
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);
    runDeviceCommand.mockResolvedValue(killed);
    await nextPoll(75);

    reload();
    const after = inScope(() => reloaded.useDevRebuild(slug));
    after.adopt(HOST);
    expect(after.run.stage).toBe(`compile`);
    expect(after.run.heardAt).toBe(Date.now());
    expect(reloaded.outOfContact(after.run, Date.now())).toBe(false);
});

// A hold at the swap gate prints nothing for as long as the owner leaves it, so its silence is not a stalled build: the
// card must neither say "quiet for 20m" nor give the run up as lost while the image sits built and waiting.
it(`waits through a gate held for longer than any quiet log is allowed, without calling it lost`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`16000`, `${DEV_REBUILD_HOLD_MARK} 1`, `#27 naming to intentic-sandbox:dev`, DEV_REBUILD_WAITING_MARK));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    expect(run.phase).toBe(`building`);
    expect(run.waiting).toBe(true);
    expect(run.hold).toBe(true);
    expect(run.quietFor).toBe(0);

    runDeviceCommand.mockResolvedValue(log(`1`, `${DEV_REBUILD_HOLD_MARK} 0`, DEV_REBUILD_WAITING_MARK, DEV_REBUILD_SWAP_MARK, `intentic: [recreate] starting`));
    await nextPoll(1);
    expect(run.waiting).toBe(false);
    expect(run.swapping).toBe(true);
    expect(run.stage).toBe(`swap`);
});

// A gate can hold all night, and its log says nothing new until it opens. Each read is a command on the owner's computer.
it(`reads a held gate slowly while the window is out of sight, a build at its usual pace, and either at once on the way back`, async () => {
    const slug = nextSlug();
    // A device of its own: a run an earlier test left going is read on the way back too.
    const host = `gate-laptop`;
    const held = log(`1`, `${DEV_REBUILD_HOLD_MARK} 1`, DEV_REBUILD_WAITING_MARK);
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#8 [builder 2/9] RUN pnpm install`));
    const { run } = useDevRebuild(slug);
    const readsIn = async (ms: number): Promise<number> => {
        runDeviceCommand.mockClear();
        await advanceTimersByTimeAsync(ms);
        return runDeviceCommand.mock.calls.filter(([asked]) => asked === host).length;
    };
    try {
        await useDevRebuild(slug).start(host);
        receiveDesktopShown(false);
        await advanceTimersByTimeAsync(0);
        expect(await readsIn(60_000)).toBe(15);

        runDeviceCommand.mockResolvedValue(held);
        await nextPoll(1);
        expect(run.waiting).toBe(true);
        expect(await readsIn(60 * 60_000)).toBe(180);
        expect(run.phase).toBe(`building`);

        receiveDesktopShown(true);
        expect(await readsIn(0)).toBe(1);
        expect(await readsIn(60_000)).toBe(15);
    } finally {
        receiveDesktopShown(true);
    }
});

it(`settles a cancelled build as cancelled, not failed`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`0`, `#9 [builder 5/9] RUN cargo build`, DEV_REBUILD_CANCEL_MARK, `${DEV_REBUILD_EXIT_MARK} 130`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    expect(run.phase).toBe(`cancelled`);
    expect(rebuildRunning(run.phase)).toBe(false);
});

it(`asks the machine to cancel, and reads the log again at once rather than in four seconds`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#9 [builder 5/9] RUN cargo build`));
    const follower = useDevRebuild(slug);
    await follower.start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockResolvedValueOnce({ ok: true, refused: false, message: `Cancelled.` });
    runDeviceCommand.mockResolvedValue(log(`0`, DEV_REBUILD_CANCEL_MARK, `${DEV_REBUILD_EXIT_MARK} 130`));
    expect(await follower.cancel(HOST)).toBeUndefined();
    await advanceTimersByTimeAsync(0);

    expect(runDeviceCommand).toHaveBeenCalledWith(HOST, `dev-rebuild-cancel`);
    expect(follower.run.phase).toBe(`cancelled`);
});

it(`hands back the machine's sentence when a cancel comes too late, and keeps the run going`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `intentic: [recreate] starting`));
    const follower = useDevRebuild(slug);
    await follower.start(HOST);
    await nextPoll(1);

    const late = `The rebuild is already restarting the sandbox onto its new image.`;
    runDeviceCommand.mockResolvedValueOnce({ ok: false, refused: false, message: late });
    expect(await follower.cancel(HOST)).toBe(late);
    expect(rebuildRunning(follower.run.phase)).toBe(true);
});

it(`draws a hold at once and puts it back when the machine refuses it`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `${DEV_REBUILD_HOLD_MARK} 0`, `working`));
    const follower = useDevRebuild(slug);
    await follower.start(HOST);
    await nextPoll(1);
    expect(follower.run.hold).toBe(false);

    runDeviceCommand.mockResolvedValueOnce({ ok: true, refused: false, message: `Held.` });
    expect(await follower.setPolicy(HOST, `manual`)).toBeUndefined();
    expect(follower.run.hold).toBe(true);
    expect(runDeviceCommand).toHaveBeenCalledWith(HOST, `dev-rebuild-hold`);

    runDeviceCommand.mockResolvedValueOnce({ ok: false, refused: true, message: `Run commands is off.` });
    expect(await follower.release(HOST)).toBe(`Run commands is off.`);
    expect(follower.run.hold).toBe(true);
});

// RESTART NOW IS ANSWERED BY THE PRESS. The gate looks for its file every two seconds and the log is read every four, so
// a run that waited for the log to say the swap began stood unchanged for seconds after the press: the toast's button
// looked dead and was pressed again and again. The press now ends the hold on this page at once.
const heldAtGate = (): ReturnType<typeof log> => log(`1`, `${DEV_REBUILD_HOLD_MARK} 1`, `#27 naming to intentic-sandbox:dev`, DEV_REBUILD_WAITING_MARK);

it(`leaves the held gate the moment Restart now is pressed, before the machine has answered`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(heldAtGate());
    const follower = useDevRebuild(slug);
    await follower.start(HOST);
    await nextPoll(1);
    expect(follower.run.waiting).toBe(true);

    let answer: ((result: { ok: true; refused: false; message: string }) => void) | undefined;
    runDeviceCommand.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const released = follower.release(HOST);

    expect(follower.run.waiting).toBe(false);
    expect(follower.run.stage).toBe(`swap`);
    expect(follower.run.releasedAt).toBeDefined();
    answer?.({ ok: true, refused: false, message: `Released.` });
    expect(await released).toBeUndefined();
    expect(runDeviceCommand).toHaveBeenCalledWith(HOST, `dev-rebuild-release`);
});

// 2026-12-22: the platform this sandbox's tunnel rides went down while a rebuild had been held at its gate for seven hours.
// ic cannot pass the gate while the hold file is there, so the silence was the connection's, whatever the page thought.
it(`keeps a held gate held through a silence, which cannot be its restart`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(heldAtGate());
    const { run, start } = useDevRebuild(slug);
    await start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockRejectedValue(severed);
    await nextPoll(40);
    expect(run.phase).toBe(`building`);
    expect(run.waiting).toBe(true);
    expect(run.stage).toBe(`image`);
    expect(run.trouble).toBe(`The sandbox stopped responding.`);
    expect(outOfContact(run, Date.now())).toBe(false);

    runDeviceCommand.mockResolvedValue(heldAtGate());
    await nextPoll(1);
    expect(run.waiting).toBe(true);
    expect(run.trouble).toBeUndefined();
});

it(`does not take a silence while the packages compile for the restart, with an image still to build`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `${DEV_REBUILD_HOLD_MARK} 0`, `@intentic/sandbox:build: cache miss, executing 1a`));
    const { run, start } = useDevRebuild(slug);
    await start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockRejectedValue(severed);
    await nextPoll(1);
    expect(run.phase).toBe(`building`);
    expect(run.stage).toBe(`compile`);
});

// "Once no agent is mid-turn": the sandbox lets the gate through itself, and the silence that follows IS the restart.
it(`reads the silence after the sandbox let its own gate through as the restart`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(heldAtGate());
    const { run, start, letThrough } = useDevRebuild(slug);
    await start(HOST);
    await nextPoll(1);

    letThrough();
    expect(run.waiting).toBe(false);
    expect(run.stage).toBe(`swap`);
    runDeviceCommand.mockRejectedValue(severed);
    await nextPoll(1);
    expect(run.phase).toBe(`restarting`);
});

it(`keeps the press through a read that finds the gate not yet looked, and lets the gate's own word take over`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(heldAtGate());
    const follower = useDevRebuild(slug);
    await follower.start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockResolvedValueOnce({ ok: true, refused: false, message: `Released.` });
    await follower.release(HOST);
    // The read lands before the gate's next look: the hold file is gone, the gate's word is still "waiting".
    runDeviceCommand.mockResolvedValue(log(`1`, `${DEV_REBUILD_HOLD_MARK} 0`, DEV_REBUILD_WAITING_MARK));
    await nextPoll(1);
    expect(follower.run.waiting).toBe(false);

    runDeviceCommand.mockResolvedValue(log(`1`, `${DEV_REBUILD_HOLD_MARK} 0`, DEV_REBUILD_WAITING_MARK, DEV_REBUILD_SWAP_MARK, `intentic: [recreate] starting`));
    await nextPoll(1);
    expect(follower.run.waiting).toBe(false);
    expect(follower.run.swapping).toBe(true);
    expect(follower.run.releasedAt).toBeUndefined();
});

it(`puts the held gate and its button back when the machine refuses Restart now`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(heldAtGate());
    const follower = useDevRebuild(slug);
    await follower.start(HOST);
    await nextPoll(1);
    const { stage, waitingSince } = follower.run;

    runDeviceCommand.mockResolvedValueOnce({ ok: false, refused: true, message: `Run commands is off.` });
    expect(await follower.release(HOST)).toBe(`Run commands is off.`);

    const { run } = follower;
    expect(run.waiting).toBe(true);
    expect(run.stage).toBe(stage);
    // The owner's wait goes on from where it began: the press that never took is no end to it.
    expect(run.waitingSince).toBe(waitingSince);
    expect(run.waits).toHaveLength(0);
    expect(run.releasedAt).toBeUndefined();
    expect(rebuildRunning(follower.run.phase)).toBe(true);
});

it(`gives the press up when the gate is still holding long after it, and offers the restart again`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(heldAtGate());
    const follower = useDevRebuild(slug);
    await follower.start(HOST);
    await nextPoll(1);

    runDeviceCommand.mockResolvedValueOnce({ ok: true, refused: false, message: `Released.` });
    await follower.release(HOST);
    await nextPoll(1);
    expect(follower.run.waiting).toBe(false);

    await nextPoll(8);
    expect(follower.run.waiting).toBe(true);
    expect(follower.run.releasedAt).toBeUndefined();
});

// THE RESTART'S TIMING TRAVELS WITH THE START. The card used to lay it itself once the start resolved, so a reader who
// left Environment in between had it sent from a dead component, and a refusal said to nobody. The start lays it now,
// as the levers' own run, and a refusal with no card left to say it is a receipt.
it(`lays the timing picked with the start once the build is under way, with no card left, and says a refusal as a receipt`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockImplementation((_host: string, command: string) =>
        Promise.resolve(
            command === `dev-rebuild`
                ? started
                : command === `dev-rebuild-hold`
                  ? { ok: false, refused: true, message: `Run commands is off.` }
                  : log(`1`, `${DEV_REBUILD_HOLD_MARK} 0`, `working`),
        ),
    );
    const { run, start } = useDevRebuild(slug);
    // The card that asked is gone: nothing watches the run's levers.
    scope.stop();
    await start(HOST, `manual`);
    await advanceTimersByTimeAsync(0);

    expect(runDeviceCommand).toHaveBeenCalledWith(HOST, `dev-rebuild-hold`);
    expect(run.hold).not.toBe(true);
    expect(operationAt(REBUILD_POLICY(slug))?.state).toBe(`failed`);
    expect(useNotifications().receipt.value).toMatchObject({ tone: `problem`, detail: `Run commands is off.` });
});

it(`refuses a second pick of the timing while one is still out, from any card`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `${DEV_REBUILD_HOLD_MARK} 0`, `working`));
    const follower = useDevRebuild(slug);
    await follower.start(HOST);
    await nextPoll(1);

    let answer: ((result: { ok: true; refused: false; message: string }) => void) | undefined;
    runDeviceCommand.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const first = follower.setPolicy(HOST, `manual`);
    const other = useDevRebuild(slug);
    expect(await other.setPolicy(HOST, `built`)).toBeUndefined();
    expect(runDeviceCommand.mock.calls.filter(([, command]) => command === `dev-rebuild-release`)).toHaveLength(0);
    answer?.({ ok: true, refused: false, message: `Held.` });
    expect(await first).toBeUndefined();
    expect(follower.run.hold).toBe(true);
});

// Turbo's own count is the compile's progress: the step that only ever pulsed. Its total is turbo's own once the summary
// says it, and the last run's before then.
it(`fills the compile from turbo's count against the last run's total`, async () => {
    const slug = nextSlug();
    localStorage.setItem(`intentic.devRebuild.${slug}.took`, JSON.stringify({ v: 2, ms: { compile: 60_000, image: 240_000, swap: 30_000 }, tasks: 40, at: 1 }));
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `${DEV_REBUILD_TASKS_MARK} 20 -`, `@intentic/sandbox:build: cache miss, executing 1a`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(1);

    expect(run.stage).toBe(`compile`);
    expect(run.tasks).toEqual({ started: 20, total: undefined });
    expect(run.fraction).toBeGreaterThan(0);
});

// What the next card says "how long is left" from: kept only from a run this browser started and saw through.
it(`keeps a finished run's step lengths for the next one`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `${DEV_REBUILD_TASKS_MARK} 4 -`, `@intentic/base:build: cache hit, replaying logs 1`));
    const { run } = useDevRebuild(slug);
    await useDevRebuild(slug).start(HOST);
    await nextPoll(2);
    runDeviceCommand.mockResolvedValue(log(`1`, `#8 [builder 2/9] RUN pnpm install`));
    await nextPoll(2);
    runDeviceCommand.mockResolvedValue(log(`1`, `intentic: [recreate] starting`));
    await nextPoll(2);
    runDeviceCommand.mockResolvedValue(log(`0`, `${DEV_REBUILD_TASKS_MARK} 48 48`, `intentic: done`, `${DEV_REBUILD_EXIT_MARK} 0`));
    await nextPoll(1);

    expect(run.phase).toBe(`done`);
    const past = pastRebuild(slug);
    expect(past?.tasks).toBe(48);
    expect(past?.ms.compile).toBeGreaterThan(0);
    expect(past?.ms.image).toBeGreaterThan(0);
});
