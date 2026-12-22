import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { HandedSetup, RunEvent } from "../desktop";

// This device's card for a setup handed over: drawn from what the app says of it, whether this page was here when it began
// or opened in the middle, and answered by the app. When it runs, waits or is given up is the app's own
// (src-tauri/src/handed_setup.rs, with its own tests). The app is Tauri's own IPC mock.

// The kit's device readout (reached through ./machine) asks media queries at import; nothing here is about the screen.
Object.defineProperty(window, `matchMedia`, {
    value: (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }),
    configurable: true,
});

const { activeRun, eventsOf, keep, running } = await import("./runs");
const machine = await import("./machine");

const line = (text: string, event?: Extract<RunEvent, { kind: `line` }>[`event`]): RunEvent => ({
    kind: `line`,
    run: `setup`,
    stream: `stdout`,
    text,
    event,
});
const view = (over: Partial<HandedSetup> = {}): HandedSetup => ({
    id: `sandbox-setup:cmsandbox0001`,
    name: `work`,
    sandboxId: `cmsandbox0001`,
    slug: null,
    state: `running`,
    away: false,
    parked: false,
    expired: false,
    resuming: false,
    resumedHow: null,
    stopping: false,
    wasStopped: false,
    error: null,
    requirements: [],
    rows: [],
    requirementsShown: false,
    awaitingConsent: false,
    bar: { steps: [{ phase: `pulling-image`, state: `running`, share: 1 }], percent: 37 },
    dockerReady: null,
    log: null,
    ...over,
});

// What the app holds when the page asks, what it is told while the answer is on its way, and what the page asked of it.
let held: { view: HandedSetup | null; lines: RunEvent[] } = { view: null, lines: [] };
let meanwhile: () => void = () => undefined;
let calls: { command: string; args: unknown }[] = [];
let tell: (view: HandedSetup | null) => void = () => undefined;

beforeEach(() => {
    held = { view: null, lines: [] };
    meanwhile = () => undefined;
    calls = [];
    keep(`setup`, []);
    machine.dockerReady.value = undefined;
    mockIPC(
        (command, args) => {
            calls.push({ command, args });
            if (command === `handed_setup`) {
                const answer = held;
                meanwhile();
                return answer;
            }
            return null;
        },
        { shouldMockEvents: true },
    );
});
afterEach(() => clearMocks());

const { emit } = await import("@tauri-apps/api/event");
const opened = async () => {
    const setup = await freshImport<typeof import("./setup")>("./setup", import.meta.url);
    tell = (now) => void emit(`desktop://handed-setup`, now);
    await setup.followSetup();
    return setup;
};
const logged = (): string[] => eventsOf(`setup`).flatMap((event) => (event.kind === `line` ? [event.text] : []));
const acts = (): unknown[] => calls.filter((call) => call.command === `handed_setup_act`).map((call) => call.args);

describe(`a page opened while a setup runs`, () => {
    it(`draws the run where it is, with everything it has said`, async () => {
        held = {
            view: view({
                requirements: [{ id: `wsl-features`, title: `Turn on WSL`, action: `restart` }],
                rows: [{ id: `wsl-features`, state: `running`, detail: null, needs: `you` }],
                requirementsShown: true,
            }),
            lines: [line(`one`), line(`two`)],
        };
        const setup = await opened();
        expect(setup.setupMode.value).toBe(true);
        expect(setup.pending.value?.name).toBe(`work`);
        expect(setup.progressShown.value?.percent).toBe(37);
        expect(setup.requirements.value[0]).toMatchObject({ id: `wsl-features`, title: `Turn on WSL` });
        expect(setup.requirementState.value[`wsl-features`]).toEqual({ id: `wsl-features`, state: `running`, needsYou: true });
        expect(logged()).toEqual([`one`, `two`]);
        // The machine is busy with it, whoever started it: nothing else runs meanwhile.
        expect([activeRun.value, running.value]).toEqual([`setup`, true]);
    });

    it(`loses no line and repeats none that arrive while it is asking`, async () => {
        held = { view: view(), lines: [line(`one`), line(`two`), line(`three`)] };
        keep(`setup`, [line(`three`)]);
        const setup = await opened();
        setup.recordSetup(line(`four`));
        expect(logged()).toEqual([`one`, `two`, `three`, `four`]);
    });

    it(`keeps what it was told while asking over the older answer`, async () => {
        held = { view: view(), lines: [] };
        meanwhile = () => tell(view({ state: `failed`, error: `Docker would not start` }));
        const setup = await opened();
        expect(setup.setupError.value).toBe(`Docker would not start`);
        expect(running.value).toBe(false);
    });

    it(`draws nothing where nothing is handed over, nor for a run that has let go`, async () => {
        const setup = await opened();
        expect(setup.setupMode.value).toBe(false);
        tell(view());
        expect(setup.setupMode.value).toBe(true);
        tell(null);
        expect([setup.setupMode.value, setup.pending.value, activeRun.value]).toEqual([false, undefined, undefined]);
    });
});

describe(`the setup's log`, () => {
    it(`holds what a run said and never its markers, and begins afresh with the next run`, async () => {
        const setup = await opened();
        setup.recordSetup({ kind: `started`, run: `setup`, log: `/logs/one` });
        setup.recordSetup(line(`checking this computer`));
        setup.recordSetup(line(`intentic-requirement-state: {…}`, { event: `requirementState`, id: `docker`, state: `done`, detail: null }));
        setup.recordSetup({ kind: `exit`, run: `setup`, code: 1, ok: false });
        tell(view({ state: `failed` }));
        expect(logged()).toEqual([`checking this computer`]);
        // Tried again: on its way before its script is, and the old words are gone already.
        tell(view());
        expect(logged()).toEqual([]);
    });
});

describe(`the card's presses`, () => {
    it(`are the app's to answer, by the setup they are about`, async () => {
        held = { view: view({ state: `waiting`, waitingFor: `restart`, requirementsShown: true }), lines: [] };
        const setup = await opened();
        await setup.installRequirements();
        await setup.endSession(`signout`);
        await setup.backToWorkspace();
        const id = `sandbox-setup:cmsandbox0001`;
        expect(acts()).toEqual([
            { id, act: `consent` },
            { id, act: `sign-out` },
            { id, act: `put-away` },
        ]);
        expect(calls.at(-1)?.command).toBe(`workspace_open`);
    });

    it(`are nobody's once the setup is gone`, async () => {
        const setup = await opened();
        await setup.stopSetup();
        expect(acts()).toEqual([]);
    });
});

it(`still offers the restart a card put away was waiting for`, async () => {
    const setup = await opened();
    tell(view({ state: `waiting`, waitingFor: `restart`, away: true }));
    expect([setup.setupMode.value, setup.sessionEndAwaited.value]).toEqual([false, true]);
    // Waiting for this PC's own setup is that setup's to say.
    tell(view({ state: `waiting`, waitingFor: `restart`, parked: true }));
    expect(setup.sessionEndAwaited.value).toBe(false);
});

it(`takes the app's newer word on Docker, and leaves a start pressed here since alone`, async () => {
    const setup = await opened();
    expect(setup.setupMode.value).toBe(false);
    tell(view({ dockerReady: false }));
    expect(machine.dockerReady.value).toBe(false);
    machine.dockerReady.value = true;
    tell(view({ dockerReady: false, error: `x` }));
    expect(machine.dockerReady.value).toBe(true);
});
