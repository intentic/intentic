import type { ContainerSpec, ContainerState, DockerEngine } from "../docker.js";
import { CONTAINER, CONTAINER_LABELS, DocumentServer, ENTRYPOINT, IMAGE, RESTART_POLICY, SETUP_DONE_MARKER } from "../document-server.js";

// The cache tag every container these tests create is given.
const TAG = `c0ffee`.padEnd(32, `0`);
// A container as this backend creates one today, stopped, on port 5000.
const current = (overrides: Partial<ContainerState> = {}): ContainerState => ({
    running: false,
    hostPort: 5000,
    image: IMAGE,
    env: [`JWT_SECRET=sec`, `HASH=${TAG}`],
    labels: CONTAINER_LABELS,
    restart: RESTART_POLICY,
    startedAt: 0,
    entrypoint: ENTRYPOINT,
    ...overrides,
});

// The lifecycle against a scripted engine: what the owner's start does, what an open does after it, and what is
// recreated rather than reused.

interface Scripted {
    readonly engine: DockerEngine;
    readonly calls: string[];
    state: { container: ContainerState | undefined; image: boolean; off: string | undefined; healthy: boolean; setupDone: boolean };
}

const scripted = (initial: Partial<Scripted[`state`]> = {}): Scripted => {
    const calls: string[] = [];
    const state: Scripted[`state`] = { container: undefined, image: false, off: undefined, healthy: true, setupDone: true, ...initial };
    const engine: DockerEngine = {
        unreachable: async () => state.off,
        imagePresent: async () => state.image,
        pull: async (_ref, onProgress) => {
            calls.push(`pull`);
            onProgress(40);
            onProgress(100);
            state.image = true;
        },
        inspect: async () => state.container,
        create: async (name, spec: ContainerSpec) => {
            calls.push(`create ${name} ${spec.hostPort} ${spec.env.join(` `)}${spec.entrypoint === ENTRYPOINT ? ` +setup-once` : ``}`);
            state.container = {
                running: false,
                hostPort: spec.hostPort,
                image: spec.image,
                env: [...spec.env],
                labels: spec.labels,
                restart: RESTART_POLICY,
                startedAt: 0,
                entrypoint: spec.entrypoint ?? [],
            };
        },
        start: async (name) => {
            calls.push(`start ${name}`);
            state.container = state.container === undefined ? undefined : { ...state.container, running: true };
        },
        stop: async (name) => {
            calls.push(`stop ${name}`);
            state.container = state.container === undefined ? undefined : { ...state.container, running: false };
        },
        remove: async (name) => {
            calls.push(`remove ${name}`);
            state.container = undefined;
        },
        logs: async () => (state.setupDone ? `...\n${SETUP_DONE_MARKER}\n` : `ds:converter: started\n`),
    };
    return { engine, calls, state };
};

const server = (script: Scripted, overrides: Partial<ConstructorParameters<typeof DocumentServer>[0]> = {}): DocumentServer =>
    new DocumentServer({
        engine: script.engine,
        image: IMAGE,
        secret: `sec`,
        log: () => undefined,
        healthy: async () => script.state.healthy,
        freePort: async () => 4321,
        sleep: async () => undefined,
        cacheTag: () => TAG,
        ...overrides,
    });

describe(`the owner's start`, () => {
    it(`pulls once, creates the container with the secret and the private-address allowance, and waits for health`, async () => {
        const script = scripted();
        const docs = server(script);
        expect(await docs.start()).toEqual({ state: `starting` });
        await docs.settled();
        expect(script.calls).toEqual([
            `pull`,
            `create ${CONTAINER} 4321 JWT_ENABLED=true JWT_SECRET=sec JWT_HEADER=Authorization ALLOW_PRIVATE_IP_ADDRESS=true HASH=${TAG} +setup-once`,
            `start ${CONTAINER}`,
        ]);
        expect(await docs.status()).toEqual({ state: `ready` });
        expect(docs.running()).toEqual({ port: 4321 });
        // A second start is idle work: the container is up.
        expect(await docs.start()).toEqual({ state: `ready` });
    });

    it(`reports the pull as it goes, says once why a start failed, and tries again on the next`, async () => {
        const script = scripted();
        const seen: unknown[] = [];
        const docs: DocumentServer = server(script, {
            engine: {
                ...script.engine,
                pull: async (ref, onProgress) => {
                    onProgress(37);
                    seen.push(await docs.status());
                    if (seen.length === 1) {
                        throw new Error(`registry timeout`);
                    }
                    await script.engine.pull(ref, onProgress);
                },
            },
        });
        await docs.start();
        await docs.settled();
        expect(seen).toEqual([{ state: `pulling`, percent: 37 }]);
        // Reported once to the next poll, then cleared: the card shows the failure and offers the start again.
        expect(await docs.ensureRunning()).toEqual({ state: `error`, detail: `registry timeout` });
        expect(await docs.ensureRunning()).toEqual({ state: `not-started` });
        expect(await docs.start()).toEqual({ state: `starting` });
        await docs.settled();
        expect(await docs.status()).toEqual({ state: `ready` });
    });
});

describe(`readiness`, () => {
    it(`waits for the entrypoint's final banner even though the healthcheck already answers`, async () => {
        const script = scripted({ image: true, setupDone: false });
        let polls = 0;
        const docs = server(script, {
            // The banner shows up on the third poll, as fonts finish and the services come back.
            sleep: async () => {
                polls += 1;
                script.state.setupDone = polls >= 3;
            },
        });
        await docs.start();
        expect(await docs.status()).toEqual({ state: `starting` });
        await docs.settled();
        expect(polls).toBe(3);
        expect(docs.running()).toEqual({ port: 4321 });
    });
});

describe(`an open after that`, () => {
    it(`brings a stopped container back up without pulling`, async () => {
        const script = scripted({ image: true, container: current() });
        const docs = server(script);
        // Two tabs asking at once share one start.
        expect(await Promise.all([docs.ensureRunning(), docs.ensureRunning()])).toEqual([{ state: `starting` }, { state: `starting` }]);
        await docs.settled();
        expect(script.calls).toEqual([`start ${CONTAINER}`]);
        expect(await docs.ensureRunning()).toEqual({ state: `ready` });
        expect(docs.running()).toEqual({ port: 5000 });
    });

    // Without the entrypoint a container regenerates fonts, themes and gzip on every start; without a tag of its own
    // every start renames the static files and empties the browser's cache of them.
    it.each<[string, Partial<ContainerState>]>([
        [`another image`, { image: `onlyoffice/documentserver:8.2.3` }],
        [`another secret`, { env: [`JWT_SECRET=old`, `HASH=${TAG}`] }],
        [`no restart policy`, { restart: `no` }],
        [`no setup-once entrypoint`, { entrypoint: [] }],
        [`no cache tag of its own`, { env: [`JWT_SECRET=sec`] }],
    ])(`recreates a container with %s, once`, async (_what, outdated) => {
        const script = scripted({ image: true, container: current({ running: true, ...outdated }) });
        const docs = server(script);
        await docs.ensureRunning();
        await docs.settled();
        expect(script.calls).toEqual([
            `remove ${CONTAINER}`,
            `create ${CONTAINER} 4321 JWT_ENABLED=true JWT_SECRET=sec JWT_HEADER=Authorization ALLOW_PRIVATE_IP_ADDRESS=true HASH=${TAG} +setup-once`,
            `start ${CONTAINER}`,
        ]);
        expect(docs.running()).toEqual({ port: 4321 });
        // Recreated, it is adopted as it is from then on.
        const again = scripted({ image: true, container: script.state.container });
        const adopted = server(again);
        await adopted.ensureRunning();
        await adopted.settled();
        expect(again.calls).toEqual([`start ${CONTAINER}`]);
    });

    it(`starts a server that stopped answering again, as a new run that holds none of the sessions before it`, async () => {
        const script = scripted({ image: true, container: current({ running: true }) });
        const docs = server(script);
        expect(docs.run()).toBe(0);
        await docs.ensureRunning();
        await docs.settled();
        // Still answering: the same run.
        expect(await docs.ensureRunning()).toEqual({ state: `ready` });
        expect([docs.running(), docs.run()]).toEqual([{ port: 5000 }, 1]);
        script.state.healthy = false;
        expect(await docs.ensureRunning()).toEqual({ state: `starting` });
        expect(docs.running()).toBeUndefined();
        script.state.healthy = true;
        await docs.settled();
        expect([docs.running(), docs.run()]).toEqual([{ port: 5000 }, 2]);
    });
});

describe(`at boot`, () => {
    it(`leaves a stopped container stopped, and does nothing without a container or an engine`, async () => {
        const stopped = scripted({ image: true, container: current() });
        await server(stopped).adopt();
        expect(stopped.calls).toEqual([]);
        const none = scripted();
        await server(none).adopt();
        expect(none.calls).toEqual([]);
        const off = scripted({ off: `no engine`, container: current({ running: true }) });
        await server(off).adopt();
        expect(off.calls).toEqual([]);
    });
});

// The container carries `restart: unless-stopped`, so once started it outlives every document anyone opened.
// Measured four hours after last use: 27 processes, 122 MB resident and 2.6 GB of swap.
describe(`the idle stop`, () => {
    const MINUTE = 60_000;
    const WINDOW = 30 * MINUTE;

    it(`holds a server that is still being asked for, and stops one nobody has asked for`, async () => {
        jest.useFakeTimers();
        try {
            const script = scripted();
            const docs = server(script);
            await docs.start();
            await docs.settled();

            // A server just brought up counts as used; the clock starts at the healthcheck, not at zero.
            expect(await docs.stopIfIdle(WINDOW)).toBe(false);
            jest.advanceTimersByTime(WINDOW - MINUTE);
            expect(await docs.stopIfIdle(WINDOW)).toBe(false);

            // `running()` is the listener asking where to proxy, which is the only thing that refreshes the clock.
            expect(docs.running()).toEqual({ port: 4321 });
            jest.advanceTimersByTime(WINDOW - MINUTE);
            expect(await docs.stopIfIdle(WINDOW)).toBe(false);
            expect(script.calls).not.toContain(`stop ${CONTAINER}`);

            jest.advanceTimersByTime(2 * MINUTE);
            expect(await docs.stopIfIdle(WINDOW)).toBe(true);
            expect(script.calls).toContain(`stop ${CONTAINER}`);
            expect(docs.running()).toBeUndefined();
        } finally {
            jest.useRealTimers();
        }
    });

    // A deadline, not a sweep: nothing is armed while no server runs, and a server in use pushes its deadline back.
    it(`stops by itself at the end of the idle window, and arms nothing while no server runs`, async () => {
        jest.useFakeTimers();
        try {
            const script = scripted();
            const docs = server(script);
            let editors = 0;
            const letGo = docs.stopWhenIdle(WINDOW, () => editors);
            expect(jest.getTimerCount()).toBe(0);
            await docs.start();
            await docs.settled();
            expect(jest.getTimerCount()).toBe(1);

            // Due with an editor still connected: held, and armed again for a whole window.
            editors = 1;
            jest.advanceTimersByTime(WINDOW);
            await docs.settled();
            for (let turn = 0; turn < 5; turn += 1) {
                await Promise.resolve();
            }
            expect(script.calls).not.toContain(`stop ${CONTAINER}`);
            expect(jest.getTimerCount()).toBe(1);

            editors = 0;
            jest.advanceTimersByTime(WINDOW);
            for (let turn = 0; turn < 5; turn += 1) {
                await Promise.resolve();
            }
            expect(script.calls).toContain(`stop ${CONTAINER}`);
            expect(jest.getTimerCount()).toBe(0);
            letGo();
        } finally {
            jest.useRealTimers();
        }
    });

    // Stopped, not removed: the next open must find the SAME container on the port the editor was handed, or an idle
    // stop would cost an address as well as a restart.
    it(`comes back on the same container and port, without recreating it`, async () => {
        const script = scripted();
        const docs = server(script);
        await docs.start();
        await docs.settled();
        expect(await docs.stopIfIdle(0)).toBe(true);
        expect(script.state.container?.running).toBe(false);

        expect(await docs.ensureRunning()).toEqual({ state: `starting` });
        await docs.settled();
        expect(docs.running()).toEqual({ port: 4321 });
        expect(script.calls.filter((call) => call.startsWith(`create `))).toHaveLength(1);
    });

    it(`does not stop a server that was never up, nor one mid-start`, async () => {
        const never = scripted();
        expect(await server(never).stopIfIdle(0)).toBe(false);
        expect(never.calls).toEqual([]);

        // Mid-start: `start` leaves the work in flight, and stopping under it would race the healthcheck.
        const starting = scripted();
        const docs = server(starting);
        void docs.start();
        expect(await docs.stopIfIdle(0)).toBe(false);
        expect(starting.calls).not.toContain(`stop ${CONTAINER}`);
        await docs.settled();
    });
});
