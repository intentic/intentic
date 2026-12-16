// HOW LONG EACH RUNNER RUNS. A runner is work no screen owns; what is pinned here is the one promise the registry makes
// about each lifetime: started where and when it says, stopped when it ends, and never running twice.
import { type App, createApp, inject, nextTick, onScopeDispose, ref, watch } from "vue";
import type { WindowRole } from "../../lib/windows/windowRole";
import { type Runner, type RunnerLifetime, runnerRunning, startRunners } from "./runners";

// One runner of each kind, counting its starts and its stops, and saying which sandbox each start was for.
const counted = (name: string, lifetime: RunnerLifetime) => {
    const starts: (string | undefined)[] = [];
    let stops = 0;
    const runner: Runner = {
        name,
        lifetime,
        start: ({ sandboxId }) => {
            starts.push(sandboxId);
            onScopeDispose(() => {
                stops += 1;
            });
        },
    };
    return {
        runner,
        starts,
        stops: (): number => stops,
    };
};

const place = (role: WindowRole = `main`) => {
    const session = ref(true);
    const sandboxId = ref<string | undefined>(`s1`);
    return { session, sandboxId, place: { role, session: () => session.value, sandboxId: () => sandboxId.value } };
};

let stops: (() => void)[] = [];
const start = (app: App, runners: readonly Runner[], where: Parameters<typeof startRunners>[2]): (() => void) => {
    const stop = startRunners(app, runners, where);
    stops.push(stop);
    return stop;
};

afterEach(() => {
    for (const stop of stops) {
        stop();
    }
    stops = [];
});

test(`a sandbox switch stops a sandbox runner at once and starts it again for the next sandbox`, async () => {
    const box = counted(`box`, `sandbox`);
    const session = counted(`session`, `session`);
    const here = place();
    start(createApp({}), [box.runner, session.runner], here.place);
    expect(box.starts).toEqual([`s1`]);

    here.sandboxId.value = `s2`;
    // Before anything else hears of the switch, the runner for the sandbox left is gone.
    expect(box.stops()).toBe(1);
    await nextTick();
    expect({ box: box.starts, stopped: box.stops(), session: session.starts, sessionStopped: session.stops() }).toEqual({
        box: [`s1`, `s2`],
        stopped: 1,
        session: [undefined],
        sessionStopped: 0,
    });
});

test(`a switch through several sandboxes in one tick starts the last one's alone`, async () => {
    const box = counted(`box`, `sandbox`);
    const here = place();
    start(createApp({}), [box.runner], here.place);
    here.sandboxId.value = `s2`;
    here.sandboxId.value = `s3`;
    await nextTick();
    expect({ starts: box.starts, stops: box.stops() }).toEqual({ starts: [`s1`, `s3`], stops: 1 });
});

test(`the end of the session stops its runners and the sandbox's, and its return starts them again`, async () => {
    const session = counted(`session`, `session`);
    const box = counted(`box`, `sandbox`);
    const window = counted(`window`, `window`);
    let ownStops = 0;
    // A loop of its own, stopped through the scope it started in.
    const loader: Runner = {
        name: `loader`,
        lifetime: `session`,
        start: () =>
            onScopeDispose(() => {
                ownStops += 1;
            }),
    };
    const here = place();
    start(createApp({}), [window.runner, session.runner, box.runner, loader], here.place);

    here.session.value = false;
    await nextTick();
    expect({ session: session.stops(), box: box.stops(), window: window.stops(), loader: ownStops }).toEqual({ session: 1, box: 1, window: 0, loader: 1 });
    expect([`session`, `box`, `loader`, `window`].map(runnerRunning)).toEqual([false, false, false, true]);

    here.session.value = true;
    await nextTick();
    expect({ session: session.starts.length, box: box.starts, window: window.starts.length }).toEqual({ session: 2, box: [`s1`, `s1`], window: 1 });
});

test(`a sandbox runner waits for a sandbox, and a session one for the session`, async () => {
    const session = counted(`session`, `session`);
    const box = counted(`box`, `sandbox`);
    const here = place();
    here.session.value = false;
    here.sandboxId.value = undefined;
    start(createApp({}), [session.runner, box.runner], here.place);
    expect([session.starts, box.starts]).toEqual([[], []]);
    here.session.value = true;
    await nextTick();
    expect([session.starts, box.starts]).toEqual([[undefined], []]);
    here.sandboxId.value = `s1`;
    await nextTick();
    expect([session.starts, box.starts]).toEqual([[undefined], [`s1`]]);
});

test(`a second start is a no-op, for a runner listed twice and for a second start of the registry alike`, async () => {
    const session = counted(`session`, `session`);
    const window = counted(`window`, `window`);
    const here = place();
    const app = createApp({});
    start(app, [window.runner, window.runner, session.runner], here.place);
    const second = start(app, [window.runner, session.runner], here.place);
    await nextTick();
    expect({ window: window.starts.length, session: session.starts.length }).toEqual({ window: 1, session: 1 });

    // The second start started nothing, so its stop stops nothing.
    second();
    expect({ window: window.stops(), session: session.stops() }).toEqual({ window: 0, session: 0 });
});

test(`a popped-out window starts only window runners, whatever the session`, async () => {
    for (const role of [`floating`, `screen`] as const) {
        const window = counted(`window-${role}`, `window`);
        const session = counted(`session-${role}`, `session`);
        const box = counted(`box-${role}`, `sandbox`);
        const here = place(role);
        start(createApp({}), [window.runner, session.runner, box.runner], here.place);
        here.sandboxId.value = `s2`;
        await nextTick();
        expect({ role, window: window.starts.length, session: session.starts.length, box: box.starts.length }).toEqual({ role, window: 1, session: 0, box: 0 });
    }
});

test(`a runner starts in the app's context, so what the app provides reaches it`, () => {
    const app = createApp({});
    app.provide(`client`, `the app's`);
    let found: string | undefined;
    start(app, [{ name: `injecting`, lifetime: `window`, start: () => void (found = inject<string>(`client`)) }], place().place);
    expect(found).toBe(`the app's`);
});

test(`a runner that cannot start keeps none of the others from starting, and is not counted as running`, () => {
    const error = jest.spyOn(console, `error`).mockImplementation(() => undefined);
    const window = counted(`after`, `window`);
    const broken: Runner = {
        name: `broken`,
        lifetime: `window`,
        start: () => {
            throw new Error(`no`);
        },
    };
    start(createApp({}), [broken, window.runner], place().place);
    expect({ broken: runnerRunning(`broken`), after: window.starts.length }).toEqual({ broken: false, after: 1 });
    error.mockRestore();
});

test(`a runner's watches end with it`, async () => {
    const source = ref(0);
    const seen: number[] = [];
    const box: Runner = { name: `watching`, lifetime: `session`, start: () => void watch(source, (now) => seen.push(now)) };
    const here = place();
    start(createApp({}), [box], here.place);
    source.value = 1;
    await nextTick();
    here.session.value = false;
    await nextTick();
    source.value = 2;
    await nextTick();
    expect(seen).toEqual([1]);
});
