import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SandboxSummary } from "@intentic/api-contract";
import { CiRunsResponseSchema } from "@intentic/sandbox-contract/schemas/ci";
import { advanceTimersByTimeAsync, realSleep, realYield, stubGlobal } from "@intentic/testing/bun";
import { json, quietBackends, type Heard } from "./testing/quietBackends";
import { sampleAnswer } from "./testing/schemaSample";
import { watchWakeups, type Wakeup } from "./testing/wakeups";

/* AN EDITOR LEFT ALONE DOES NOTHING. The whole app (main.ts: App.vue, its router and stores) signed in to one sandbox,
   behind a platform and a daemon that answer every route and have nothing to say (testing/quietBackends.ts), on a fake
   clock with every timer counted by the site that armed it (testing/wakeups.ts). Left for an hour on screen it asks
   only what is listed below, each with its reason; hidden for an hour it asks nothing and wakes for nothing; shown again
   it refreshes at once, without waiting on a clock. A poll creeping back in fails here: move it to an event, or keep it
   with an `allow(product-polling)` pragma, a reason and a stop while hidden, and list it below. Never list one silently.

   `IDLE_REPORT=1` prints what each phase asked and woke for. */

const PLATFORM = `http://localhost`;
const DAEMON = `https://sandbox.test`;
const SANDBOX_ID = `sb-idle`;
const USER = { id: `user-1`, email: `ada@example.test`, name: `Ada`, image: null };
const SANDBOX: SandboxSummary = {
    id: SANDBOX_ID,
    name: `idle`,
    image: null,
    color: `#b9995f`,
    daemonUrl: DAEMON,
    lastSeenAt: new Date().toISOString(),
    setupCodeClaimedAt: null,
    setupReport: null,
    bootReport: null,
    announceRefusal: null,
    removedAt: null,
    removedBy: null,
    token: `connect-token`,
    tier: `owner`,
    providedAddress: false,
    localHostname: null,
    hosted: null,
    hostReport: null,
};

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
// Long enough for boot's reads, retries and first warm-up to finish, so the hour after it measures only the idle.
const BOOT_MS = 10 * MINUTE_MS;
// What a window going out of sight may still finish: work in flight when it hid, and its goodbye (presence going away,
// the usage and call-rate notes said on the way out), each delivered within its own debounce.
const GOODBYE_MS = 10_000;

// The repository's root, from this suite's place in it (`<root>/_editor/web/src/`).
const ROOT = join(import.meta.dir, `..`, `..`, `..`);
const PRAGMA = `allow(product-polling)`;

/** Something an idle phase may do: at most `most` times, for `why`; a kept timer names the file carrying its PRAGMA. */
interface Allowed {
    readonly most: number;
    readonly why: string;
    readonly pragma?: string;
}

const EXTENSION_BACKSTOP = `_shared/extension-api/src/background.ts`;
// A ten-minute backstop's reads in an hour: six, or seven where both ends of the hour catch one.
const TEN_MINUTELY = 7;

// Requests in a visible idle hour, by route (quietBackends.ts `Heard`). The /events stream is not among them: it is
// opened once at boot, stays open, and its heartbeats are the daemon's, not requests.
const VISIBLE_REQUESTS = new Map<string, Allowed>([
    [
        `daemon ALL /x/*`,
        {
            most: 60,
            why: `Pipelines' CI runs, its badge's 60 s backstop (pipelines/src/attention/ciAttention.ts): nothing local observes the CI provider, so the timer is the whole feed; it stops while hidden`,
            pragma: EXTENSION_BACKSTOP,
        },
    ],
    [
        `daemon automations.list`,
        {
            most: TEN_MINUTELY,
            why: `Automations' badge, its 10 min backstop for a switch-off whose file wake was missed (automations/src/attention.ts); stops while hidden`,
            pragma: EXTENSION_BACKSTOP,
        },
    ],
    [
        `daemon approvals.list`,
        {
            most: TEN_MINUTELY,
            why: `Approvals' badge, its 10 min backstop: hook sets live off /work, where no file wake reaches (approvals/src/extension.ts); stops while hidden`,
            pragma: EXTENSION_BACKSTOP,
        },
    ],
    [`daemon approvals.hookRequests`, { most: TEN_MINUTELY, why: `the same backstop's second read`, pragma: EXTENSION_BACKSTOP }],
    [`daemon extensions.recordUsage`, { most: 6, why: `the extension host's usage note, flushed after the backstops' calls (extension-host/sandboxUsage.ts); follows them, never on its own` }],
    [
        `daemon logs.report`,
        {
            most: 6,
            why: `the window's call-rate report, one period after the first call above (app/perf/requestRate.ts); none without calls`,
            pragma: `_editor/web/src/app/perf/requestRate.ts`,
        },
    ],
    [`daemon system.presence`, { most: 1, why: `telling the sandbox this reader went idle, once, at the idle threshold after the last input (workbench/presence/usePresence.ts)` }],
]);

// What follows a write to the cache (the reads above landing): one snapshot of it, at idle (lib/queryPersistence.ts).
const SNAPSHOT_FOLLOWS = `follows the cache moving (a read above landing): one persisted snapshot, at idle`;

// Timer callbacks in a visible idle hour, by `<kind> <file>` of the site that armed them (wakeups.ts `Wakeup`).
const VISIBLE_TIMERS = new Map<string, Allowed>([
    [
        `interval _editor/web/src/client/sandbox/pageWake.ts`,
        { most: 240, why: `a 15 s beat while the page is shown: a machine that slept says nothing else; stops while hidden`, pragma: `_editor/web/src/client/sandbox/pageWake.ts` },
    ],
    [`interval ${EXTENSION_BACKSTOP}`, { most: 60 + 2 * TEN_MINUTELY, why: `the three badge backstops above`, pragma: EXTENSION_BACKSTOP }],
    [`timeout _editor/ui/src/composables/useNow.ts`, { most: 60, why: `the minute clock behind readouts of relative time on screen; stops while hidden`, pragma: `_editor/ui/src/composables/useNow.ts` }],
    [
        `timeout _editor/web/src/models/providers/capacity/verdictClock.ts`,
        {
            most: 60,
            why: `the account verdicts' minute, while something reads one and the window is seen (pace marks move with the clock); stops while hidden`,
            pragma: `_editor/web/src/models/providers/capacity/verdictClock.ts`,
        },
    ],
    [`interval _editor/ui/src/composables/usePoll.ts`, { most: 4 + 60, why: `what is deployed (app/appUpdate.ts), every 15 min: the platform pushes nothing to a page; and, once nobody has touched the app for half an hour, one look a minute in place of every other timed or pushed read (unattendedReads.ts); both stop while hidden`, pragma: `_editor/web/src/workbench/window/unattendedReads.ts` }],
    [`timeout _editor/web/src/app/perf/requestRate.ts`, { most: 6, why: `the call-rate report's period, armed by its first call`, pragma: `_editor/web/src/app/perf/requestRate.ts` }],
    [`timeout _editor/web/src/lib/queryPersistence.ts`, { most: 60, why: SNAPSHOT_FOLLOWS }],
    [`idle _editor/web/src/lib/whenIdle.ts`, { most: 60, why: SNAPSHOT_FOLLOWS }],
    [`timeout _editor/web/src/extension-host/sandboxUsage.ts`, { most: 6, why: `the usage note's flush after an extension's calls` }],
    [`timeout _editor/web/src/app/clientDiagnostics.ts`, { most: 6, why: `delivering the call-rate report` }],
    [`timeout _editor/web/src/workbench/presence/usePresence.ts`, { most: 1, why: `the idle presence's debounce` }],
    [`timeout _editor/web/src/workbench/window/attended.ts`, { most: 1, why: `the moment the app has gone untouched for half an hour, once (workbench/window/attended.ts)` }],
]);

// What the first GOODBYE_MS out of sight may still do: finish what was in flight and say goodbye, once each, in answer
// to the window hiding.
const GOODBYE_REQUESTS = new Map<string, Allowed>([
    [`daemon system.presence`, { most: 1, why: `telling the sandbox nobody is looking, so it pushes to the phone instead (workbench/presence/usePresence.ts)` }],
    [`daemon extensions.recordUsage`, { most: 1, why: `the extension usage note, flushed on hiding, as a mobile page may be killed hidden (extension-host/sandboxUsage.ts)` }],
    [`daemon logs.report`, { most: 1, why: `the call-rate period, reported on the way out (main.ts ends it on hiding)` }],
]);
const GOODBYE_TIMERS = new Map<string, Allowed>([
    [`timeout _editor/web/src/workbench/presence/usePresence.ts`, { most: 1, why: `the presence report's debounce` }],
    [`timeout _editor/web/src/app/clientDiagnostics.ts`, { most: 1, why: `delivering the call-rate report` }],
    [`timeout _editor/web/src/lib/queryPersistence.ts`, { most: 1, why: `${SNAPSHOT_FOLLOWS}, for one that landed as the window hid` }],
    [`idle _editor/web/src/lib/whenIdle.ts`, { most: 1, why: SNAPSHOT_FOLLOWS }],
]);

// The rest of the hidden hour: nothing. An entry here needs a reason no event could stand in for.
const HIDDEN_REQUESTS = new Map<string, Allowed>();
const HIDDEN_TIMERS = new Map<string, Allowed>();

jest.useFakeTimers();
const wakeups = watchWakeups();

const backends = quietBackends({
    platformOrigin: PLATFORM,
    daemonOrigin: DAEMON,
    user: USER,
    sandbox: SANDBOX,
    answers: {
        // The one extension backend a page reads on its own (the Pipelines board's runs); any other is not installed.
        "daemon ALL /x/*": (_request, url) =>
            url.pathname === `/x/intentic.pipelines/runs` ? sampleAnswer(CiRunsResponseSchema).value : json({ error: `no backend` }, 404),
    },
});
stubGlobal(`fetch`, backends.fetch);

// No IndexedDB under jsdom: every open fails, as a browser refusing storage does, which the app's mirrors survive.
class FailedRequest {
    readonly error = new DOMException(`no IndexedDB here`, `UnknownError`);
    onerror: (() => void) | null = null;
    constructor() {
        queueMicrotask(() => this.onerror?.());
    }
}
stubGlobal(`indexedDB`, { open: () => new FailedRequest(), deleteDatabase: () => new FailedRequest(), databases: async () => [] });

// Sockets the page opens, by address; none answers. The idle phases expect none at all.
const sockets: string[] = [];
class SilentSocket extends EventTarget {
    static readonly CONNECTING = 0;
    readonly readyState = 0;
    constructor(readonly url: string) {
        super();
        sockets.push(url);
    }
    send(): void {}
    close(): void {}
}
stubGlobal(`WebSocket`, SilentSocket);
stubGlobal(`EventSource`, SilentSocket);

let visibility: DocumentVisibilityState = `visible`;
Object.defineProperty(document, `visibilityState`, { configurable: true, get: () => visibility });
Object.defineProperty(document, `hidden`, { configurable: true, get: () => visibility === `hidden` });
const turn = (state: DocumentVisibilityState): void => {
    visibility = state;
    document.dispatchEvent(new Event(`visibilitychange`));
};

// Signed in to the sandbox as a returning reader is: the account's active sandbox and its daemon session, kept.
localStorage.setItem(`intentic.activeSandboxId`, SANDBOX_ID);
localStorage.setItem(`intentic.session.${SANDBOX_ID}`, JSON.stringify({ token: `idle-daemon-session`, expiresAt: Date.now() + 30 * 86_400_000, email: USER.email }));
document.body.innerHTML = `<div id="app"></div>`;
history.replaceState(null, ``, `/s/${SANDBOX_ID}/agents`);

// Lets every promise chain a step started run out, on the real clock; the fake one does not move.
const settle = async (rounds = 50): Promise<void> => {
    for (let round = 0; round < rounds; round += 1) {
        await realYield();
    }
};

// Modules load on the real clock, however far the fake one is moved: the app's at boot, then each view's and each warm-up's
// as boot reaches it. A step of boot ends once nothing has been asked, armed or drawn for this many looks, so all of it
// is over before an hour is measured.
const LOADED_LOOKS = 5;
const LOOK_MS = 40;

const loaded = async (): Promise<void> => {
    let seen = ``;
    for (let same = 0; same < LOADED_LOOKS; ) {
        await realSleep(LOOK_MS);
        await settle();
        const now = `${backends.heard.length} ${jest.getTimerCount()} ${document.querySelectorAll(`*`).length}`;
        same = now === seen ? same + 1 : 0;
        seen = now;
    }
};

/** What one stretch of fake time saw: requests by route, and timer callbacks by the site that armed them. */
interface Phase {
    readonly requests: ReadonlyMap<string, number>;
    readonly timers: readonly Wakeup[];
}

const tally = (heard: readonly Heard[]): ReadonlyMap<string, number> => {
    const counts = new Map<string, number>();
    for (const { route } of heard) {
        counts.set(route, (counts.get(route) ?? 0) + 1);
    }
    return counts;
};

const table = (label: string, { requests, timers }: Phase): string =>
    [
        `${label}: requests`,
        ...[...requests].toSorted(([, a], [, b]) => b - a).map(([route, count]) => `${String(count).padStart(6)}  ${route}`),
        `${label}: timers`,
        ...timers.map(({ kind, site, fired }) => `${String(fired).padStart(6)}  ${kind} ${site}`),
    ].join(`\n`);

const live = async (label: string, ms: number): Promise<Phase> => {
    wakeups.reset();
    const from = backends.heard.length;
    await advanceTimersByTimeAsync(ms);
    await settle();
    const seen = { requests: tally(backends.heard.slice(from)), timers: wakeups.fired() };
    if (process.env[`IDLE_REPORT`] !== undefined) {
        console.warn(table(label, seen));
    }
    return seen;
};

// Everything a phase did past what it may: each with what it was allowed and, for a timer, the stack that armed it.
const overAllowance = (seen: Phase, requests: ReadonlyMap<string, Allowed>, timers: ReadonlyMap<string, Allowed>): readonly string[] => [
    ...[...seen.requests].flatMap(([route, count]) => {
        const allowed = requests.get(route);
        return allowed !== undefined && count <= allowed.most ? [] : [`${count}× request ${route}, allowed ${allowed?.most ?? 0}`];
    }),
    ...seen.timers.flatMap(({ kind, site, file, fired, stack }) => {
        const allowed = timers.get(`${kind} ${file}`);
        return allowed !== undefined && fired <= allowed.most ? [] : [`${fired}× ${kind} ${site}, allowed ${allowed?.most ?? 0}, armed:\n${stack}`];
    }),
];

// As a production build: no dev stylesheet. The app reads import.meta.env, its own object since Bun 1.5.
process.env[`DEV`] = ``;
import.meta.env.DEV = false;
// The whole app's modules, loaded here on the real clock so no test's time pays for them; it boots as the first phase
// moves the fake one.
await import(`./main`);

afterAll(() => {
    wakeups.restore();
    jest.useRealTimers();
});

describe(`the editor left alone`, () => {
    it(`names a kept timer's pragma for every allowance that is one`, () => {
        const kept = [...VISIBLE_REQUESTS.values(), ...VISIBLE_TIMERS.values(), ...HIDDEN_REQUESTS.values(), ...HIDDEN_TIMERS.values()].flatMap(({ pragma }) =>
            pragma === undefined ? [] : [pragma],
        );
        const unmarked = [...new Set(kept)].filter((file) => !readFileSync(join(ROOT, file), `utf8`).includes(PRAGMA));
        expect(unmarked).toEqual([]);
    });

    it(`boots signed in to the sandbox's board, with its event stream open`, async () => {
        for (let minute = 0; minute < BOOT_MS / MINUTE_MS; minute += 1) {
            await loaded();
            await advanceTimersByTimeAsync(MINUTE_MS);
        }
        await loaded();
        expect(location.pathname).toBe(`/s/${SANDBOX_ID}/agents`);
        expect(backends.streams.filter((stream) => !stream.closed())).toHaveLength(1);
        // Every sampled answer parsed by its own schema, so nothing below is the app retrying a refused answer.
        expect([...backends.unparsed]).toEqual([]);
    });

    it(`asks nothing in an hour on screen beyond its event stream and the listed backstops`, async () => {
        const hour = await live(`visible hour`, HOUR_MS);

        expect(overAllowance(hour, VISIBLE_REQUESTS, VISIBLE_TIMERS)).toEqual([]);
        // The stream boot opened is the one still open: no reconnect, no second dial.
        expect(hour.requests.get(`daemon system.events`)).toBeUndefined();
        expect(backends.streams.filter((stream) => !stream.closed())).toHaveLength(1);
        expect(sockets).toEqual([]);
    });

    it(`asks nothing and wakes for nothing in an hour out of sight`, async () => {
        turn(`hidden`);
        const goodbye = await live(`hiding`, GOODBYE_MS);
        const rest = await live(`hidden hour`, HOUR_MS - GOODBYE_MS);

        expect(overAllowance(goodbye, GOODBYE_REQUESTS, GOODBYE_TIMERS)).toEqual([]);
        expect(overAllowance(rest, HIDDEN_REQUESTS, HIDDEN_TIMERS)).toEqual([]);
        expect(sockets).toEqual([]);
    });

    it(`refreshes at once when it is seen again, each read once, without waiting on a clock`, async () => {
        wakeups.reset();
        const from = backends.heard.length;
        const shownAt = Date.now();
        turn(`visible`);
        await settle();
        const refreshed = backends.heard.slice(from);
        if (process.env[`IDLE_REPORT`] !== undefined) {
            console.warn(table(`return`, { requests: tally(refreshed), timers: wakeups.fired() }));
        }

        // The board's own reads, asked again at the instant it was seen: the fake clock never moved.
        expect(refreshed.map(({ route }) => route)).toEqual(expect.arrayContaining([`daemon agents.list`, `daemon workspace.tree`, `daemon git.changes`]));
        expect(refreshed.filter(({ at }) => at !== shownAt)).toEqual([]);
        expect([...tally(refreshed)].filter(([, count]) => count > 1)).toEqual([]);
        // On the stream it already had open.
        expect(tally(refreshed).get(`daemon system.events`)).toBeUndefined();
    });
});
