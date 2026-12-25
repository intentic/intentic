import type { OnboardingPrefetch, OnboardingSetup } from "../desktop";
import { eventReason, mapPrefetch, NO_PREFETCH, NO_SETUP, orphanedEvent, prefetchEvents, setupEvents } from "./pcEvents";

// What the funnel hears of this PC's own setup and the download started at first launch. On 2026-10-12 a reader's
// download said `failed` and nothing more, his setup said nothing for two hours, and a resume after a restart could never
// be told: each case below is one of those, told now.

const NOW = 1_791_000_000_000;
const LOG = `C:\\Users\\prf game\\.intentic\\logs\\desktop-pc-image-20261012-110745.log`;

const prefetch = (state: OnboardingPrefetch[`state`], more: Partial<OnboardingPrefetch> = {}): OnboardingPrefetch => ({ state, done: 0, total: 0, ...more });

// Snapshots fed in order, as pc.ts does, a minute apart, and what was told.
const told = <Raw, Memory>(snapshots: readonly Raw[], none: Memory, from: Raw | undefined, step: (raw: Raw, previous: Raw | undefined, memory: Memory, at: number) => { memory: Memory; tracked: readonly (readonly [string, unknown])[] }) => {
    let memory = none;
    return snapshots.flatMap((raw, index) => {
        const { tracked, ...next } = step(raw, snapshots[index - 1] ?? from, memory, NOW + index * 60_000);
        memory = next.memory;
        return tracked.map(([, properties]) => properties);
    });
};
const playPrefetch = (...snapshots: readonly OnboardingPrefetch[]) => told(snapshots, NO_PREFETCH, undefined, prefetchEvents);
const playSetup = (...snapshots: readonly OnboardingSetup[]) =>
    told<OnboardingSetup, typeof NO_SETUP>(snapshots, NO_SETUP, { state: `idle` }, (raw, previous, memory) => setupEvents(raw, previous ?? { state: `idle` }, memory, { minutes: 25, now: NOW }));

// Nothing sent names a home folder, an account or any other path; what explains the failure stays.
it.each<[string, string, string | undefined]>([
    [`could not write C:\\Users\\prf game\\.intentic\\image-cache\\x\\blobs: access denied for prf game`, `could not write <path> access denied for <user>`, LOG],
    [`the lock at /home/ann/.intentic/image-cache/lock is held`, `the lock at <path> is held`, undefined],
    [`cannot open /var/run/docker.sock`, `cannot open <path>`, undefined],
    [`C:\\Users\\prf game\\.intentic\\engine: denied to prf game`, `<path> denied to <user>`, undefined],
    [`ghcr.io/intentic/sandbox:stable: failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine`, `ghcr.io/intentic/sandbox:stable: failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine`, undefined],
    [`GET https://ghcr.io/v2/intentic/sandbox/manifests/stable: 503`, `GET https://ghcr.io/v2/intentic/sandbox/manifests/stable: 503`, undefined],
])(`sends %s without paths or accounts`, (said, sent, log) => {
    expect(eventReason(said, log)).toBe(sent);
});

describe(`the download`, () => {
    it(`tells a failure with its phase, reason and how far it got, its retry, and the give-up after it`, () => {
        const failure = { phase: `image`, exitCode: 1, reason: `verify C:\\Users\\prf game\\.intentic\\image-cache\\blob failed`, log: LOG } as const;
        const failed = { action: `failed`, phase: `image`, exitCode: 1, reason: `verify <path> failed`, done: 700, total: 900 };
        expect(
            playPrefetch(
                prefetch(`running`, { attempt: 1, done: 10, total: 900 }),
                prefetch(`running`, { attempt: 1, done: 500, total: 900 }),
                prefetch(`failed`, { attempt: 1, done: 700, total: 900, failure, retryAt: 1 }),
                prefetch(`running`, { attempt: 2 }),
                prefetch(`failed`, { attempt: 2, done: 700, total: 900, failure }),
            ),
        ).toEqual([{ action: `started` }, { ...failed, attempt: 1, willRetry: true }, { action: `retried`, attempt: 2 }, { ...failed, attempt: 2, willRetry: false }]);
        expect(mapPrefetch(prefetch(`failed`, { failure, retryAt: 1 }))).toMatchObject({ reason: `verify <path> failed`, retrying: true });
    });

    it(`tells stepping aside for a setup and coming back apart from a failure, and times it from its first start`, () => {
        expect(
            playPrefetch(
                prefetch(`running`, { attempt: 1, done: 100, total: 900 }),
                prefetch(`yielded`, { attempt: 1, done: 100, total: 900 }),
                prefetch(`running`, { attempt: 2, done: 100, total: 900 }),
                prefetch(`done`, { attempt: 2, done: 900, total: 900 }),
            ),
        ).toEqual([{ action: `started` }, { action: `yielded`, done: 100, total: 900 }, { action: `resumed`, from: `yielded` }, { action: `done`, seconds: 180, bytes: 900 }]);
    });
});

describe(`the PC setup`, () => {
    it(`tells a resume after a restart from what the app kept across it, once`, () => {
        const resumed: OnboardingSetup = { state: `running`, percent: 0, resumed: true, parkedAt: NOW / 1000 - 30 * 60 };
        expect(playSetup(resumed, { ...resumed, percent: 40 }, { state: `ready` })).toEqual([
            { action: `resumedAfterRestart`, minutes: 30 },
            { action: `ready`, minutes: 25 },
        ]);
    });

    it(`counts Windows' refusals in a row across the runs between them, none a resume, afresh once a setup ends otherwise`, () => {
        const refused: OnboardingSetup = { state: `waiting`, for: `admin` };
        const pressed: OnboardingSetup = { state: `running`, percent: 0 };
        expect(playSetup(pressed, refused, pressed, refused, { state: `failed`, reason: `x` }, pressed, refused)).toMatchObject([
            { action: `adminRefused`, repeat: 1 },
            { action: `adminRefused`, repeat: 2 },
            { action: `failed` },
            { action: `adminRefused`, repeat: 1 },
        ]);
    });

    it(`tells a setup gone quiet once, with where it was, and again for a later quiet stretch`, () => {
        const quietSince = NOW / 1000 - 21 * 60;
        const running = { state: `running`, percent: 38, step: `Turning on WSL` } as const;
        const stalled: OnboardingSetup = { ...running, quietSince };
        expect(playSetup(running, stalled, stalled, { ...running, percent: 50 }, { ...stalled, percent: 50, quietSince: quietSince + 120 })).toEqual([
            { action: `stalled`, step: `Turning on WSL`, percent: 38, minutes: 21 },
            { action: `stalled`, step: `Turning on WSL`, percent: 50, minutes: 19 },
        ]);
    });

    it(`tells a failure the step it stopped at, its scrubbed reason, and its problem, fix and cause apart (2026-11-21)`, () => {
        const problem = `Windows ran out of network buffers as WSL started (0x80072747, WSAENOBUFS).`;
        const reason = [`could not write C:\\Users\\prf game\\.intentic\\engine: denied`, `problem: ${problem}`, `fix:     restart the PC.`].join(`\n`);
        expect(playSetup({ state: `running`, percent: 10, step: `Starting the engine` }, { state: `failed`, reason })).toMatchObject([
            { action: `failed`, step: `Starting the engine`, reason: expect.stringMatching(/^could not write <path> denied/u), problem, fix: `restart the PC.`, cause: `winsock-buffers` },
        ]);
    });

    it(`left behind by the last run of the app, is told with how long ago it started and the requirement it was on`, () => {
        expect(orphanedEvent({ startedAt: NOW / 1000 - 110 * 60, step: `wsl-features` }, NOW)?.[1]).toEqual({ action: `orphaned`, step: `wsl-features`, minutes: 110 });
        expect(orphanedEvent(undefined, NOW)).toBeUndefined();
    });
});
